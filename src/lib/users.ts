/* Accounts: a name in small letters and a password (scrypt hash).
   Neon when DATABASE_URL is set, otherwise .data/users.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { promisify } from "node:util";
import { NAME_RE, same } from "./session";
import { FIRST_TEAM, FIRST_TEAM_NAME, FIRST_CLUB, FIRST_CLUB_NAME, FIRST_CLUB_COUNTRY, settingKey, teamOfKey, type Team } from "./teams";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: ScryptOptions) => Promise<Buffer>;

export { NAME_RE };

/* Password hashes: "scrypt$<N>$<r>$<p>$<salt>$<hash>" (salt and hash in base64). Hashes
   from before the cost was stored are "scrypt$<salt>$<hash>" at Node's defaults (N=2^14,
   r=8, p=1). Every hash keeps working at the cost stored with it; one at another cost than
   today's (the old format, or N=2^17, r=8, p=1 from before) is rewritten at today's cost
   after the next good login (needsRehash + rehash). N=2^16, r=8, p=2 is OWASP's scrypt
   option with the same work as N=2^17, p=1 but half the memory (64 MiB per hash). */
export const SCRYPT = { N: 2 ** 16, r: 8, p: 2 } as const;
const OLD_SCRYPT = { N: 2 ** 14, r: 8, p: 1 } as const;
type Cost = { N: number; r: number; p: number };
// scrypt needs about 128 * r * (N + p + 2) bytes; Node refuses anything above maxmem (default 32 MiB)
const scryptOpts = ({ N, r, p }: Cost): ScryptOptions => ({ N, r, p, maxmem: 256 * N * r });
/** CPU work of one hash at this cost: scrypt's time grows with N * r * p. */
const work = ({ N, r, p }: Cost) => N * r * p;

/** The parts of a stored hash, or null if it isn't one we can check. The cost is bounded,
    so a damaged row can't make a login allocate gigabytes. */
function parseHash(stored: string): { cost: Cost; salt: Buffer; hash: Buffer } | null {
  const parts = stored.split("$");
  if (parts[0] !== "scrypt") return null;
  let cost: Cost = OLD_SCRYPT, salt: string, hash: string;
  if (parts.length === 3) [, salt, hash] = parts;
  else if (parts.length === 6) {
    const [N, r, p] = parts.slice(1, 4).map(Number);
    if (!Number.isInteger(N) || N < 2 || N > 2 ** 20 || (N & (N - 1)) !== 0) return null;
    if (!Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 16) return null;
    cost = { N, r, p };
    [salt, hash] = parts.slice(4);
  } else return null;
  if (!salt || !hash) return null;
  return { cost, salt: Buffer.from(salt, "base64"), hash: Buffer.from(hash, "base64") };
}

export async function hashPassword(pw: string, cost: Cost = SCRYPT) {
  const salt = randomBytes(16);
  const hash = await scrypt(pw, salt, 64, scryptOpts(cost));
  return `scrypt$${cost.N}$${cost.r}$${cost.p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}
export async function checkPassword(pw: string, stored: string) {
  const h = parseHash(stored);
  if (!h || !h.hash.length) return false;
  const got = await scrypt(pw, h.salt, h.hash.length, scryptOpts(h.cost));
  return timingSafeEqual(got, h.hash);
}
/** Made at another cost than today's (the old format included): rewrite it after a good login. */
export function needsRehash(stored: string) {
  const h = parseHash(stored);
  return !h || h.cost.N !== SCRYPT.N || h.cost.r !== SCRYPT.r || h.cost.p !== SCRYPT.p;
}
/** Checked when the name is unknown, so both cases take about as long (at today's cost). */
export const DUMMY_HASH = `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${"A".repeat(22)}==$${"A".repeat(86)}==`;

/** A login's password check: against the account's hash, or against DUMMY_HASH when the
    name is unknown (`stored` null). Every failed check costs at least one hash at today's
    cost, so the time doesn't tell an unknown name from an account whose hash is cheaper
    (the old format is 1/8 of today's work): a wrong password on such a hash, or on one we
    can't read, is followed by a dummy check at today's cost. A right one on a cheaper hash
    is followed by the rehash at today's cost (login). `check` is for tests. */
export async function verifyLogin(pw: string, stored: string | null | undefined, check = checkPassword): Promise<boolean> {
  if (stored == null) { await check(pw, DUMMY_HASH); return false; }
  const ok = await check(pw, stored);
  if (!ok) {
    const h = parseHash(stored);
    if (!h || !h.hash.length || work(h.cost) < work(SCRYPT)) await check(pw, DUMMY_HASH);
  }
  return ok;
}

export const SEED_NAME = "daniel";
/** The team's shared account: logged in through the team link, never with a password. */
export const TEAM_NAME = "laget";
/** Longest team name (e.g. "Surte BK Vildkatterna"). */
export const MAX_TEAM_NAME = 60;
/** admin: edits plays and accounts. player: watches, quizzes, changes his own password.
    team: the shared account (TEAM_NAME); watches and comments like a player, but has no
    password of its own and can't change or remove itself.
    operator: the service owner, for /platform only (platform.ts). Made by
    `npm run operator:new`, never through the app; the coaches' app treats him as signed
    out (auth.ts), never counts him as an admin and never lists him. */
export type Role = "admin" | "player" | "team" | "operator";
export const OPERATOR = "operator" as const; // non-widening: { role: OPERATOR } stays a Role
/* A new account starts at a random session version, so a cookie from a removed
   account with the same name can never fit the new one. Existing accounts are 0,
   like cookies from before versions. */
const firstVersion = () => randomBytes(4).readUInt32BE() >>> 2;

/** What the caller saw when it decided on a change: the change is made only if the account
    still has this session version (and role), checked in the same write. Anything that
    happened in between (new password, "log out everywhere", new role) makes it "changed". */
export type Expect = { version: number; role?: Role };
/** Outcome of a guarded change. */
export type Guarded = { ok: true; version: number } | { ok: false; why: "missing" | "last-admin" | "changed" };
const fits = (u: { role?: Role; ver?: number }, e?: Expect) =>
  !e || ((u.ver ?? 0) === e.version && (!e.role || (u.role ?? "player") === e.role));
// serialises role changes and removals in Postgres, so two of them can't each see "2 admins"
const ADMIN_LOCK = 7_331_001;
// serialises the first team's creation (migrateTeams) across concurrent cold starts
const TEAMS_LOCK = 7_331_002;
// with the club's hash: serialises display-name checks within one club (addCoach, setDisplayName)
const NAMES_LOCK = 7_331_003;
type TeamRow = { id: string; name: string; club_id: string | null; sport: string; created_at: string | Date };
const toTeam = (r: TeamRow): Team => ({ id: r.id, name: r.name, clubId: r.club_id, sport: r.sport, createdAt: new Date(r.created_at).toISOString() });

export const MAX_EMAIL = 254;
const EMAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;.]+(\.[^\s@<>",;.]+)*\.[^\s@<>",;.]{2,}$/;
/** An e-mail address as stored: trimmed and in small letters, or null if `raw` isn't one. */
export function normalEmail(raw: string): string | null {
  const e = raw.trim().toLowerCase();
  return e.length <= MAX_EMAIL && EMAIL_RE.test(e) ? e : null;
}
/** The account's address. Only a confirmed one gets reset mail; an unconfirmed one is
    from before confirmation existed (it stays readable, but is never mailed). A new
    address waits in email_confirmations (emails.ts) and lands here when confirmed. */
export type AccountEmail = { email: string; confirmed: boolean };

/** A trainer's own two-factor state (see mfa.ts). `secret` is sealed (encrypted); while
    `on` is false it is a setup that waits for its first code. `step`: the last accepted
    time step. `backups`: how many unused backup codes are left. */
export type TwoFactor = { secret: string | null; on: boolean; step: number | null; backups: number };

export interface UserStore {
  count(): Promise<number>;
  list(): Promise<{ name: string; role: Role }[]>;
  /** Password hash and session version from one read, so a cookie is issued for
      exactly the version whose password was checked. */
  credentials(name: string): Promise<{ hash: string; version: number; twoFactor: boolean; role: Role } | null>;
  /** Role and session version, or null if there is no such account. */
  account(name: string): Promise<{ role: Role; version: number } | null>;
  /** New role (ends his sessions if it changed). Refused atomically if it would leave no admin. */
  setRole(name: string, role: Role): Promise<Guarded>;
  /** The new account's session version, or null if the name is taken. With `team`, the
      account and its membership in that team are made in one write. */
  add(name: string, hash: string, role: Role, team?: string): Promise<number | null>;
  /** The account's e-mail address, or null. */
  email(name: string): Promise<AccountEmail | null>;
  /** The account (not the team account, not the operator) whose CONFIRMED address this is (from normalEmail()). */
  nameByEmail(email: string): Promise<string | null>;
  /** A confirmed address (the link in the mail was used). An unconfirmed old copy of it on
      another account is cleared; "taken": another account has it confirmed. Never for the
      team account or the operator ("missing"). Sessions are not ended. */
  setConfirmedEmail(name: string, email: string): Promise<"ok" | "taken" | "missing">;
  /** Remove the address; only if `expect` still fits ("changed"). */
  removeEmail(name: string, expect: Expect): Promise<{ ok: true } | { ok: false; why: "missing" | "changed" }>;
  /** New password; also ends all sessions. Refused ("changed") if `expect` no longer fits. */
  setHash(name: string, hash: string, expect?: Expect): Promise<Guarded>;
  /** The same password at a higher cost: replaces the hash only while it is still `old`,
      and keeps the session version (nobody is logged out). */
  rehash(name: string, old: string, hash: string): Promise<boolean>;
  /** Ends all sessions of `name`. The new session version, or null. */
  bump(name: string): Promise<number | null>;
  /** Deletes the account (name, password hash, role, memberships: all we store about a
      person). Refused atomically if it is the last admin of a team of his (lastAdmin), or
      ("changed") if `expect` no longer fits. */
  remove(name: string, expect?: Expect): Promise<Guarded>;

  /* ---------- clubs, teams and memberships (teams.ts) ---------- */
  /** The first team and its club, and its members: every admin and player account without a
      team joins it while it is the only team; memberships of removed accounts are dropped.
      Idempotent, one transaction behind a lock. */
  migrateTeams(): Promise<void>;
  /** A new club (for tests now; sign-up later). */
  createClub(name: string, country?: string | null): Promise<string>;
  /** A new team in `clubId`. */
  createTeam(t: { name: string; clubId: string | null; sport?: string }): Promise<Team>;
  team(id: string): Promise<Team | null>;
  /** The team this account works in: his oldest team (teams.created_at, then id); the first
      team's shared account (TEAM_NAME) has no membership and is the first team's. null: none
      (the operator, an account without a team). One per account until there is a switcher. */
  teamOf(name: string): Promise<string | null>;
  /** Make `name` a member of `team` (no-op if he is). */
  join(name: string, team: string, role: Role): Promise<void>;
  /** The team's members (their account roles), by name. Not the first team's old TEAM_NAME. */
  members(team: string): Promise<{ name: string; role: Role }[]>;
  /** The team's shared account (role "team"), or null when its team login is closed. */
  teamAccount(team: string): Promise<{ name: string; version: number } | null>;
  /** The team whose team link this is (compared in constant time), or null. */
  teamByLink(token: string): Promise<string | null>;

  /* ---------- a team's settings (settingKey: the first team's are the old global rows) ---------- */
  /** The team's name (e.g. the club and team), or null for an unknown team. */
  teamName(team: string): Promise<string | null>;
  setTeamName(team: string, name: string): Promise<void>;
  /** The team's lineup as JSON (see lineup.ts), or null before anyone has saved one. */
  lineup(team: string): Promise<string | null>;
  setLineup(team: string, json: string): Promise<void>;
  /** The plays the team login may see (ids), as the admin ticked them under "Dela". */
  teamPlays(team: string): Promise<string[]>;
  setTeamPlays(team: string, ids: string[]): Promise<void>;
  /** The secret in the team link (/lag/<token>), or null when the team login is closed. */
  teamLink(team: string): Promise<string | null>;
  setTeamLink(team: string, token: string | null): Promise<void>;
  /** The last TOTP time step accepted for `name` (the operator's code, platform.ts), or null. */
  totpStep(name: string): Promise<number | null>;
  /** Record `step` as used, atomically and only if it is later than the stored one:
      false means the code (or an older one) was already used. */
  takeTotpStep(name: string, step: number): Promise<boolean>;
  /** The account's own two-factor state, or null if there is no such account. */
  twoFactor(name: string): Promise<TwoFactor | null>;
  /** A new sealed secret for setup. Only for an admin whose two-factor is off. */
  setupTwoFactor(name: string, sealed: string): Promise<boolean>;
  /** Switch it on: only if the setup secret is still `sealed`, it is off and `expect` fits.
      Records the first code's step and the backup code hashes; ends all sessions. */
  enableTwoFactor(name: string, sealed: string, step: number, backups: string[], expect: Expect): Promise<Guarded>;
  /** Switch it off and forget secret and backup codes; ends all sessions. */
  disableTwoFactor(name: string, expect: Expect): Promise<Guarded>;
  /** Like takeTotpStep, for the account's own secret (only while it is on). */
  takeTwoFactorStep(name: string, step: number): Promise<boolean>;
  /** Use up a backup code (by hash), atomically: false if it isn't one or was used. */
  useBackupCode(name: string, hash: string): Promise<boolean>;

  /* ---------- display names and the club login (coachNames.ts, clubLogin.ts) ---------- */
  /** The stored display names of these accounts (those without one are left out: they show
      derivedDisplay()). */
  displayNames(names: string[]): Promise<Record<string, string>>;
  /** The clubs that have a coach account (admin or player), by name: the login's Klubb list. */
  loginClubs(): Promise<{ id: string; name: string; country: string | null }[]>;
  /** The coach account (admin or player) of club `club` that `key` (typedKey()) names: by
      its display name (stored, or derived from its name), else by its internal name. */
  findCoach(club: string, key: string): Promise<string | null>;
  /** A new trainer (admin) with a display name, a member of `team` (in club `club`), in one
      write. Refused if the name is taken ("name") or, when `club` is given, if the display
      key is a display name or internal name of another coach of the club ("display"). */
  addCoach(a: { name: string; hash: string; team: string; club: string | null; display: string; key: string }): Promise<{ ok: true; version: number } | { ok: false; why: "name" | "display" }>;
  /** A coach's new display name, unique in `club` as for addCoach ("taken"). Sessions stay. */
  setDisplayName(name: string, club: string | null, display: string, key: string): Promise<"ok" | "taken" | "missing">;
}

/** A stored list of play ids; anything else reads as none. */
function idList(json: string | undefined): string[] {
  try {
    const v: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}

const FILE = join(process.cwd(), ".data", "users.json");
const SETTINGS = join(process.cwd(), ".data", "settings.json");
const TEAMS = join(process.cwd(), ".data", "teams.json");
/** teams: the ids of his teams (memberships; the account role counts in each). */
/** display, displayKey, club: the display name (coachNames.ts) and the club it is unique in. */
type Rec = { name: string; hash: string; role?: Role; ver?: number; email?: string; emailOk?: string; totp?: string; totpOn?: string; totpStep?: number; backup?: string[]; teams?: string[]; display?: string; displayKey?: string; club?: string };
type ClubRec = { id: string; name: string; country: string | null; createdAt: string };
const readAll = () => readJson<Rec[]>(FILE, []);
const writeAll = (u: Rec[]) => writeJson(FILE, u);
const readSettings = () => readJson<Record<string, string>>(SETTINGS, {});
const readTeams = () => readJson<{ clubs: ClubRec[]; teams: Team[] }>(TEAMS, { clubs: [], teams: [] });
/** File store: set one settings value (null removes it). */
const setSetting = (key: string, value: string | null) => locked(SETTINGS, async () => {
  const s = await readSettings();
  if (value === null) delete s[key]; else s[key] = value;
  await writeJson(SETTINGS, s);
});

/** Would removing (or demoting) admin `u` leave a team without an admin? Each of his teams
    needs another admin; an admin in no team needs another admin anywhere (as before teams). */
function lastAdmin(all: Rec[], u: Rec) {
  const mine = u.teams ?? [];
  const other = (x: Rec) => x.name !== u.name && x.role === "admin";
  return mine.length ? mine.some(t => !all.some(x => other(x) && x.teams?.includes(t))) : !all.some(other);
}

const fileStore: UserStore = {
  async count() { return (await readAll()).length; },
  async list() { return (await readAll()).map(u => ({ name: u.name, role: u.role ?? "player" as Role })).sort((a, b) => a.name.localeCompare(b.name)); },
  async credentials(name) { const u = (await readAll()).find(x => x.name === name); return u ? { hash: u.hash, version: u.ver ?? 0, twoFactor: !!u.totpOn, role: u.role ?? "player" } : null; },
  async account(name) { const u = (await readAll()).find(x => x.name === name); return u ? { role: u.role ?? "player", version: u.ver ?? 0 } : null; },
  async setRole(name, role) {
    return locked(FILE, async () => {
      const all = await readAll();
      const u = all.find(x => x.name === name);
      if (!u) return { ok: false, why: "missing" };
      if ((u.role ?? "player") === role) return { ok: true, version: u.ver ?? 0 };
      if (role !== "admin" && u.role === "admin" && lastAdmin(all, u)) return { ok: false, why: "last-admin" };
      u.role = role; u.ver = (u.ver ?? 0) + 1;
      await writeAll(all);
      return { ok: true, version: u.ver };
    });
  },
  async add(name, hash, role, team) {
    return locked(FILE, async () => {
      const all = await readAll();
      if (all.some(u => u.name === name)) return null;
      const ver = firstVersion();
      all.push({ name, hash, role, ver, ...(team ? { teams: [team] } : {}) });
      await writeAll(all);
      return ver;
    });
  },
  async email(name) {
    const u = (await readAll()).find(x => x.name === name);
    return u?.email ? { email: u.email, confirmed: !!u.emailOk } : null;
  },
  async nameByEmail(email) { return (await readAll()).find(x => x.email === email && x.emailOk && x.role !== "team" && x.role !== OPERATOR)?.name ?? null; },
  async setConfirmedEmail(name, email) {
    return locked(FILE, async () => {
      const all = await readAll();
      const u = all.find(x => x.name === name);
      if (!u || u.role === "team" || u.role === OPERATOR) return "missing" as const;
      if (all.some(x => x.email === email && x.emailOk && x.name !== name)) return "taken" as const;
      for (const x of all) if (x.email === email && x.name !== name) { delete x.email; delete x.emailOk; }
      u.email = email; u.emailOk = new Date().toISOString();
      await writeAll(all);
      return "ok" as const;
    });
  },
  async removeEmail(name, expect) {
    return locked(FILE, async () => {
      const all = await readAll();
      const u = all.find(x => x.name === name);
      if (!u) return { ok: false as const, why: "missing" as const };
      if (!fits(u, expect)) return { ok: false as const, why: "changed" as const };
      delete u.email; delete u.emailOk;
      await writeAll(all);
      return { ok: true as const };
    });
  },
  async setHash(name, hash, expect) {
    return locked(FILE, async () => {
      const all = await readAll();
      const u = all.find(x => x.name === name);
      if (!u) return { ok: false, why: "missing" };
      if (!fits(u, expect)) return { ok: false, why: "changed" };
      u.hash = hash; u.ver = (u.ver ?? 0) + 1;
      await writeAll(all);
      return { ok: true, version: u.ver };
    });
  },
  async rehash(name, old, hash) {
    return locked(FILE, async () => {
      const all = await readAll();
      const u = all.find(x => x.name === name && x.hash === old);
      if (!u) return false;
      u.hash = hash;
      await writeAll(all);
      return true;
    });
  },
  async bump(name) {
    return locked(FILE, async () => {
      const all = await readAll();
      const u = all.find(x => x.name === name);
      if (!u) return null;
      u.ver = (u.ver ?? 0) + 1;
      await writeAll(all);
      return u.ver;
    });
  },
  async remove(name, expect) {
    return locked(FILE, async () => {
      const all = await readAll();
      const u = all.find(x => x.name === name);
      if (!u) return { ok: false, why: "missing" };
      if (!fits(u, expect)) return { ok: false, why: "changed" };
      if (u.role === "admin" && lastAdmin(all, u)) return { ok: false, why: "last-admin" };
      await writeAll(all.filter(x => x.name !== name));
      return { ok: true, version: u.ver ?? 0 };
    });
  },
  async migrateTeams() {
    // users first, then teams: the same lock order as everywhere else
    return locked(FILE, () => locked(TEAMS, async () => {
      const t = await readTeams();
      if (!t.teams.some(x => x.id === FIRST_TEAM)) {
        const at = new Date().toISOString();
        if (!t.clubs.some(c => c.id === FIRST_CLUB)) t.clubs.push({ id: FIRST_CLUB, name: FIRST_CLUB_NAME, country: FIRST_CLUB_COUNTRY, createdAt: at });
        const old = (await readSettings()).teamName?.trim();
        t.teams.push({ id: FIRST_TEAM, name: old || FIRST_TEAM_NAME, clubId: FIRST_CLUB, sport: "bandy", createdAt: at });
        await writeJson(TEAMS, t);
      }
      if (t.teams.some(x => x.id !== FIRST_TEAM)) return; // only while the first team is the only one
      const all = await readAll();
      const loose = all.filter(u => (u.role ?? "player") !== "team" && u.role !== OPERATOR && !u.teams?.length);
      for (const u of loose) u.teams = [FIRST_TEAM];
      if (loose.length) await writeAll(all);
    }));
  },
  async createClub(name, country = null) {
    return locked(TEAMS, async () => {
      const t = await readTeams();
      const id = randomUUID();
      t.clubs.push({ id, name, country, createdAt: new Date().toISOString() });
      await writeJson(TEAMS, t);
      return id;
    });
  },
  async createTeam({ name, clubId, sport = "bandy" }) {
    return locked(TEAMS, async () => {
      const t = await readTeams();
      // strictly after every other team, so "oldest team first" never ties
      const last = Math.max(0, ...t.teams.map(x => Date.parse(x.createdAt)));
      const team: Team = { id: randomUUID(), name, clubId, sport, createdAt: new Date(Math.max(Date.now(), last + 1)).toISOString() };
      t.teams.push(team);
      await writeJson(TEAMS, t);
      return team;
    });
  },
  async team(id) { return (await readTeams()).teams.find(x => x.id === id) ?? null; },
  async teamOf(name) {
    const u = (await readAll()).find(x => x.name === name);
    if (!u) return null;
    const teams = (await readTeams()).teams.filter(x => u.teams?.includes(x.id))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return teams[0]?.id ?? (name === TEAM_NAME ? FIRST_TEAM : null);
  },
  async join(name, team) {
    await changeOne(name, u => {
      if (u.teams?.includes(team)) return false;
      u.teams = [...(u.teams ?? []), team];
      return true;
    });
  },
  async members(team) {
    return (await readAll()).filter(u => u.teams?.includes(team))
      .map(u => ({ name: u.name, role: u.role ?? "player" as Role })).sort((a, b) => a.name.localeCompare(b.name));
  },
  async teamAccount(team) {
    const all = await readAll();
    const u = team === FIRST_TEAM
      ? all.find(x => x.name === TEAM_NAME && x.role === "team")
      : all.find(x => x.role === "team" && x.teams?.includes(team));
    return u ? { name: u.name, version: u.ver ?? 0 } : null;
  },
  async teamByLink(token) {
    let found: string | null = null;
    // every row is compared, in constant time each
    for (const [k, v] of Object.entries(await readSettings())) {
      const team = teamOfKey(k, "teamLink");
      if (team && same(v, token) && !found) found = team;
    }
    return found;
  },
  async teamName(team) {
    const t = (await readTeams()).teams.find(x => x.id === team);
    if (!t) return null;
    // the first team's old row first: an older deployment writes only that
    return (team === FIRST_TEAM ? (await readSettings()).teamName : null) ?? t.name;
  },
  async setTeamName(team, name) {
    await locked(TEAMS, async () => {
      const t = await readTeams();
      const x = t.teams.find(y => y.id === team);
      if (!x) return;
      x.name = name;
      await writeJson(TEAMS, t);
    });
    if (team === FIRST_TEAM) await setSetting("teamName", name);
  },
  async lineup(team) { return (await readSettings())[settingKey(team, "lineup")] ?? null; },
  async setLineup(team, json) { await setSetting(settingKey(team, "lineup"), json); },
  async teamPlays(team) { return idList((await readSettings())[settingKey(team, "teamPlays")]); },
  async setTeamPlays(team, ids) { await setSetting(settingKey(team, "teamPlays"), JSON.stringify(ids)); },
  async teamLink(team) { return (await readSettings())[settingKey(team, "teamLink")] ?? null; },
  async setTeamLink(team, token) { await setSetting(settingKey(team, "teamLink"), token || null); },
  async totpStep(name) { const v = (await readSettings())["totpStep:" + name]; return v ? Number(v) : null; },
  async takeTotpStep(name, step) {
    return locked(SETTINGS, async () => {
      const s = await readSettings(), k = "totpStep:" + name;
      if (s[k] && Number(s[k]) >= step) return false;
      s[k] = String(step);
      await writeJson(SETTINGS, s);
      return true;
    });
  },
  async twoFactor(name) {
    const u = (await readAll()).find(x => x.name === name);
    return u ? { secret: u.totp ?? null, on: !!u.totpOn, step: u.totpStep ?? null, backups: u.backup?.length ?? 0 } : null;
  },
  async setupTwoFactor(name, sealed) {
    return changeOne(name, u => {
      if (u.totpOn || u.role !== "admin") return false;
      u.totp = sealed;
      return true;
    });
  },
  async enableTwoFactor(name, sealed, step, backups, expect) {
    return guarded(name, expect, u => {
      if (u.totpOn || u.totp !== sealed || u.role !== "admin") return false;
      u.totpOn = new Date().toISOString(); u.totpStep = step; u.backup = backups;
      return true;
    });
  },
  async disableTwoFactor(name, expect) {
    return guarded(name, expect, u => {
      if (!u.totpOn) return false;
      delete u.totp; delete u.totpOn; delete u.totpStep; delete u.backup;
      return true;
    });
  },
  async takeTwoFactorStep(name, step) {
    return changeOne(name, u => {
      if (!u.totpOn || (u.totpStep ?? -1) >= step) return false;
      u.totpStep = step;
      return true;
    });
  },
  async useBackupCode(name, hash) {
    return changeOne(name, u => {
      if (!u.totpOn || !u.backup?.includes(hash)) return false;
      u.backup = u.backup.filter(h => h !== hash);
      return true;
    });
  },

  /* ---------- display names and the club login ---------- */
  async displayNames(names) {
    const want = new Set(names);
    return Object.fromEntries((await readAll()).filter(u => want.has(u.name) && u.display).map(u => [u.name, u.display!]));
  },
  async loginClubs() {
    const [all, t] = await Promise.all([readAll(), readTeams()]);
    return t.clubs.filter(c => all.some(u => isCoach(u) && inClub(u, c.id, t.teams)))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(c => ({ id: c.id, name: c.name, country: c.country }));
  },
  async findCoach(club, key) {
    const [all, t] = await Promise.all([readAll(), readTeams()]);
    const mine = all.filter(u => isCoach(u) && inClub(u, club, t.teams)).sort((a, b) => a.name.localeCompare(b.name));
    return (mine.find(u => (u.displayKey ?? u.name) === key) ?? mine.find(u => u.name === key))?.name ?? null;
  },
  async addCoach({ name, hash, team, club, display, key }) {
    return locked(FILE, async () => {
      const all = await readAll();
      if (all.some(u => u.name === name)) return { ok: false as const, why: "name" as const };
      if (club && handleTaken(all, (await readTeams()).teams, club, key, name)) return { ok: false as const, why: "display" as const };
      const ver = firstVersion();
      all.push({ name, hash, role: "admin", ver, teams: [team], display, displayKey: key, ...(club ? { club } : {}) });
      await writeAll(all);
      return { ok: true as const, version: ver };
    });
  },
  async setDisplayName(name, club, display, key) {
    return locked(FILE, async () => {
      const all = await readAll();
      const u = all.find(x => x.name === name);
      if (!u || !isCoach(u)) return "missing" as const;
      if (club && handleTaken(all, (await readTeams()).teams, club, key, name)) return "taken" as const;
      u.display = display; u.displayKey = key;
      if (club && !u.club) u.club = club;
      await writeAll(all);
      return "ok" as const;
    });
  },
};

/* File store, club login: a coach account is an admin or (old) player account; it is in a
   club by the club stored with it, else by any of its teams (accounts from before). */
const isCoach = (u: Rec) => u.role === "admin" || (u.role ?? "player") === "player";
const inClub = (u: Rec, club: string, teams: Team[]) =>
  u.club ? u.club === club : teams.some(t => t.clubId === club && !!u.teams?.includes(t.id));
/** Is `key` the display key or the internal name of another coach of `club` than `self`? */
const handleTaken = (all: Rec[], teams: Team[], club: string, key: string, self: string) =>
  all.some(o => o.name !== self && isCoach(o) && inClub(o, club, teams) && ((o.displayKey ?? o.name) === key || o.name === key));

/** File store: change one account under the lock; `change` returns false to write nothing. */
function changeOne(name: string, change: (u: Rec) => boolean) {
  return locked(FILE, async () => {
    const all = await readAll();
    const u = all.find(x => x.name === name);
    if (!u || !change(u)) return false;
    await writeAll(all);
    return true;
  });
}
/** File store: a change that also ends all sessions, made only if `expect` fits. */
function guarded(name: string, expect: Expect, change: (u: Rec) => boolean): Promise<Guarded> {
  return locked(FILE, async () => {
    const all = await readAll();
    const u = all.find(x => x.name === name);
    if (!u) return { ok: false, why: "missing" };
    if (!fits(u, expect) || !change(u)) return { ok: false, why: "changed" };
    u.ver = (u.ver ?? 0) + 1;
    await writeAll(all);
    return { ok: true, version: u.ver };
  });
}

function neonStore(url: string): UserStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  const init = () => (ready ??= (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS users (
        name text PRIMARY KEY,
        hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'player'`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version integer NOT NULL DEFAULT 0`;
    // a trainer's own two-factor (mfa.ts): sealed secret, on since, last step, hashed backup codes
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret text`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at timestamptz`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_step integer`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_backup text[]`;
    // optional, for a password reset (resets.ts): normalEmail(), one account per address;
    // mailed only once confirmed (emails.ts)
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS email text`;
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users (email) WHERE email IS NOT NULL`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz`;
    await sql`CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text NOT NULL)`;
    // clubs and teams (teams.ts): new tables only; a later PR adds columns (plan, trial, ...)
    await sql`
      CREATE TABLE IF NOT EXISTS clubs (
        id text PRIMARY KEY,
        name text NOT NULL,
        country text,
        created_at timestamptz NOT NULL DEFAULT now()
      )`;
    await sql`
      CREATE TABLE IF NOT EXISTS teams (
        id text PRIMARY KEY,
        name text NOT NULL,
        club_id text,
        sport text NOT NULL DEFAULT 'bandy',
        created_at timestamptz NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS teams_club ON teams (club_id)`;
    // role: his role in this team; users.role still decides (per-team roles come later)
    await sql`
      CREATE TABLE IF NOT EXISTS memberships (
        name text NOT NULL,
        team_id text NOT NULL,
        role text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (name, team_id)
      )`;
    await sql`CREATE INDEX IF NOT EXISTS memberships_team ON memberships (team_id)`;
  })().catch(e => { ready = null; throw e; }));
  // display names (coachNames.ts): new nullable columns and an index over new rows only;
  // no existing row is written (their display name is derived from the name on read)
  let namesReady: Promise<unknown> | null = null;
  const initNames = () => (namesReady ??= (async () => {
    await init();
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name text`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS display_key text`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS club_id text`;
    // a backstop for accounts that carry their club; the check in addCoach/setDisplayName
    // (under NAMES_LOCK) also covers accounts from before, which are in a club by membership
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS users_club_display ON users (club_id, display_key) WHERE club_id IS NOT NULL AND display_key IS NOT NULL`;
  })().catch(e => { namesReady = null; throw e; }));
  async function getSetting(key: string) {
    await init();
    return ((await sql`SELECT value FROM settings WHERE key = ${key}`) as { value: string }[])[0]?.value ?? null;
  }
  async function putSetting(key: string, value: string) {
    await init();
    await sql`INSERT INTO settings (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  }
  return {
    async count() { await init(); return Number(((await sql`SELECT count(*)::int AS n FROM users`) as { n: number }[])[0].n); },
    async list() { await init(); return (await sql`SELECT name, role FROM users ORDER BY name`) as { name: string; role: Role }[]; },
    async credentials(name) {
      await init();
      const r = ((await sql`SELECT hash, session_version, totp_enabled_at IS NOT NULL AS tf, role FROM users WHERE name = ${name}`) as { hash: string; session_version: number; tf: boolean; role: Role }[])[0];
      return r ? { hash: r.hash, version: r.session_version, twoFactor: r.tf, role: r.role } : null;
    },
    async account(name) {
      await init();
      const r = ((await sql`SELECT role, session_version FROM users WHERE name = ${name}`) as { role: Role; session_version: number }[])[0];
      return r ? { role: r.role, version: r.session_version } : null;
    },
    async setRole(name, role) {
      await init();
      // one transaction behind a lock: the admin count is read after any other change has committed
      const [, rows] = await sql.transaction([
        sql`SELECT pg_advisory_xact_lock(${ADMIN_LOCK})`,
        sql`UPDATE users SET role = ${role}, session_version = session_version + 1
            WHERE name = ${name} AND role <> ${role}
              AND (${role} = 'admin' OR role <> 'admin' OR CASE
                WHEN EXISTS (SELECT 1 FROM memberships WHERE name = ${name}) THEN NOT EXISTS (
                  SELECT 1 FROM memberships m WHERE m.name = ${name} AND NOT EXISTS (
                    SELECT 1 FROM memberships o JOIN users a ON a.name = o.name
                    WHERE o.team_id = m.team_id AND a.role = 'admin' AND a.name <> ${name}))
                ELSE EXISTS (SELECT 1 FROM users a WHERE a.role = 'admin' AND a.name <> ${name}) END)
            RETURNING session_version`,
      ]) as [unknown, { session_version: number }[]];
      if (rows[0]) return { ok: true, version: rows[0].session_version };
      const a = await this.account(name);
      if (!a) return { ok: false, why: "missing" };
      return a.role === role ? { ok: true, version: a.version } : { ok: false, why: "last-admin" };
    },
    async add(name, hash, role, team) {
      await init();
      const [, rows] = await sql.transaction([
        // memberships left by a removed account (older code deleted only the users row) never
        // carry over to a new account with the same name
        sql`DELETE FROM memberships WHERE name = ${name} AND NOT EXISTS (SELECT 1 FROM users WHERE name = ${name})`,
        team
          // one statement: the membership only for an account this insert made (a taken name joins nothing)
          ? sql`
            WITH made AS (
              INSERT INTO users (name, hash, role, session_version) VALUES (${name}, ${hash}, ${role}, ${firstVersion()})
              ON CONFLICT DO NOTHING RETURNING name, session_version
            ), joined AS (
              INSERT INTO memberships (name, team_id, role) SELECT name, ${team}, ${role} FROM made ON CONFLICT DO NOTHING
            )
            SELECT session_version FROM made`
          : sql`INSERT INTO users (name, hash, role, session_version) VALUES (${name}, ${hash}, ${role}, ${firstVersion()}) ON CONFLICT DO NOTHING RETURNING session_version`,
      ]) as [unknown, { session_version: number }[]];
      return rows[0]?.session_version ?? null;
    },
    async email(name) {
      await init();
      const r = ((await sql`SELECT email, email_confirmed_at IS NOT NULL AS ok FROM users WHERE name = ${name}`) as { email: string | null; ok: boolean }[])[0];
      return r?.email ? { email: r.email, confirmed: r.ok } : null;
    },
    async nameByEmail(email) {
      await init();
      return ((await sql`SELECT name FROM users WHERE email = ${email} AND email_confirmed_at IS NOT NULL AND role NOT IN ('team', 'operator')`) as { name: string }[])[0]?.name ?? null;
    },
    async setConfirmedEmail(name, email) {
      await init();
      try {
        // one transaction: an unconfirmed old copy elsewhere gives way; a confirmed one wins (unique index)
        const [, rows] = await sql.transaction([
          sql`UPDATE users SET email = NULL, email_confirmed_at = NULL WHERE email = ${email} AND email_confirmed_at IS NULL AND name <> ${name}`,
          sql`UPDATE users SET email = ${email}, email_confirmed_at = now() WHERE name = ${name} AND role NOT IN ('team', 'operator') RETURNING name`,
        ]) as [unknown, unknown[]];
        return rows.length ? "ok" : "missing";
      } catch (e) {
        if ((e as { code?: string }).code === "23505") return "taken"; // unique_violation
        throw e;
      }
    },
    async removeEmail(name, expect) {
      await init();
      const rows = (await sql`UPDATE users SET email = NULL, email_confirmed_at = NULL
        WHERE name = ${name} AND session_version = ${expect.version}
          AND (${expect.role ?? null}::text IS NULL OR role = ${expect.role ?? null}::text)
        RETURNING name`) as unknown[];
      if (rows.length) return { ok: true };
      return (await this.account(name)) ? { ok: false, why: "changed" } : { ok: false, why: "missing" };
    },
    async setHash(name, hash, expect) {
      await init();
      // the expectation is part of the WHERE, so it is checked by the write itself
      const rows = (await sql`UPDATE users SET hash = ${hash}, session_version = session_version + 1
        WHERE name = ${name}
          AND (${expect?.version ?? null}::int IS NULL OR session_version = ${expect?.version ?? null}::int)
          AND (${expect?.role ?? null}::text IS NULL OR role = ${expect?.role ?? null}::text)
        RETURNING session_version`) as { session_version: number }[];
      if (rows[0]) return { ok: true, version: rows[0].session_version };
      return (await this.account(name)) ? { ok: false, why: "changed" } : { ok: false, why: "missing" };
    },
    async rehash(name, old, hash) {
      await init();
      return ((await sql`UPDATE users SET hash = ${hash} WHERE name = ${name} AND hash = ${old} RETURNING name`) as unknown[]).length > 0;
    },
    async bump(name) {
      await init();
      return ((await sql`UPDATE users SET session_version = session_version + 1 WHERE name = ${name} RETURNING session_version`) as { session_version: number }[])[0]?.session_version ?? null;
    },
    async remove(name, expect) {
      await init();
      const [, rows] = await sql.transaction([
        sql`SELECT pg_advisory_xact_lock(${ADMIN_LOCK})`,
        sql`DELETE FROM users WHERE name = ${name}
              AND (${expect?.version ?? null}::int IS NULL OR session_version = ${expect?.version ?? null}::int)
              AND (${expect?.role ?? null}::text IS NULL OR role = ${expect?.role ?? null}::text)
              AND (role <> 'admin' OR CASE
                WHEN EXISTS (SELECT 1 FROM memberships WHERE name = ${name}) THEN NOT EXISTS (
                  SELECT 1 FROM memberships m WHERE m.name = ${name} AND NOT EXISTS (
                    SELECT 1 FROM memberships o JOIN users a ON a.name = o.name
                    WHERE o.team_id = m.team_id AND a.role = 'admin' AND a.name <> ${name}))
                ELSE EXISTS (SELECT 1 FROM users a WHERE a.role = 'admin' AND a.name <> ${name}) END)
            RETURNING session_version`,
        // his memberships go with him, so a new account with the same name joins no team; only
        // when the account is really gone (a refused removal deletes nothing)
        sql`DELETE FROM memberships WHERE name = ${name} AND NOT EXISTS (SELECT 1 FROM users WHERE name = ${name})`,
      ]) as [unknown, { session_version: number }[], unknown];
      if (rows[0]) return { ok: true, version: rows[0].session_version };
      const a = await this.account(name);
      if (!a) return { ok: false, why: "missing" };
      return expect && (a.version !== expect.version || (expect.role && a.role !== expect.role)) ? { ok: false, why: "changed" } : { ok: false, why: "last-admin" };
    },
    async migrateTeams() {
      await init();
      // One transaction behind a lock, so concurrent cold starts run it one after another; each
      // write is a no-op the second time (ON CONFLICT DO NOTHING, NOT EXISTS). Nothing existing
      // is changed: plays keep team_id null (= the first team), settings rows stay where they are.
      await sql.transaction([
        sql`SELECT pg_advisory_xact_lock(${TEAMS_LOCK})`,
        // only memberships whose account is gone (removed by older code, which deleted just the users row)
        sql`DELETE FROM memberships m WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.name = m.name)`,
        sql`INSERT INTO clubs (id, name, country) VALUES (${FIRST_CLUB}, ${FIRST_CLUB_NAME}, ${FIRST_CLUB_COUNTRY}) ON CONFLICT (id) DO NOTHING`,
        sql`INSERT INTO teams (id, name, club_id, sport)
            VALUES (${FIRST_TEAM}, coalesce(nullif(btrim((SELECT value FROM settings WHERE key = 'team_name')), ''), ${FIRST_TEAM_NAME}), ${FIRST_CLUB}, 'bandy')
            ON CONFLICT (id) DO NOTHING`,
        // while the first team is the only one, every coach account without a team is in it
        // (accounts from before teams, or made by an older deployment during the deploy)
        sql`INSERT INTO memberships (name, team_id, role)
            SELECT u.name, ${FIRST_TEAM}, u.role FROM users u
            WHERE u.role IN ('admin', 'player')
              AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.name = u.name)
              AND NOT EXISTS (SELECT 1 FROM teams t WHERE t.id <> ${FIRST_TEAM})
            ON CONFLICT DO NOTHING`,
      ]);
    },
    async createClub(name, country = null) {
      await init();
      const id = randomUUID();
      await sql`INSERT INTO clubs (id, name, country) VALUES (${id}, ${name}, ${country})`;
      return id;
    },
    async createTeam({ name, clubId, sport = "bandy" }) {
      await init();
      const r = ((await sql`INSERT INTO teams (id, name, club_id, sport) VALUES (${randomUUID()}, ${name}, ${clubId}, ${sport})
        RETURNING id, name, club_id, sport, created_at`) as TeamRow[])[0];
      return toTeam(r);
    },
    async team(id) {
      await init();
      const r = ((await sql`SELECT id, name, club_id, sport, created_at FROM teams WHERE id = ${id}`) as TeamRow[])[0];
      return r ? toTeam(r) : null;
    },
    async teamOf(name) {
      await init();
      const r = ((await sql`SELECT m.team_id FROM memberships m JOIN teams t ON t.id = m.team_id
        WHERE m.name = ${name} ORDER BY t.created_at, t.id LIMIT 1`) as { team_id: string }[])[0];
      return r?.team_id ?? (name === TEAM_NAME ? FIRST_TEAM : null);
    },
    async join(name, team) {
      await init();
      await sql`INSERT INTO memberships (name, team_id, role) SELECT name, ${team}, role FROM users WHERE name = ${name} ON CONFLICT DO NOTHING`;
    },
    async members(team) {
      await init();
      return (await sql`SELECT u.name, u.role FROM memberships m JOIN users u ON u.name = m.name
        WHERE m.team_id = ${team} ORDER BY u.name`) as { name: string; role: Role }[];
    },
    async teamAccount(team) {
      await init();
      const rows = (team === FIRST_TEAM
        ? await sql`SELECT name, session_version FROM users WHERE name = ${TEAM_NAME} AND role = 'team'`
        : await sql`SELECT u.name, u.session_version FROM memberships m JOIN users u ON u.name = m.name
            WHERE m.team_id = ${team} AND u.role = 'team' ORDER BY u.name LIMIT 1`) as { name: string; session_version: number }[];
      return rows[0] ? { name: rows[0].name, version: rows[0].session_version } : null;
    },
    async teamByLink(token) {
      await init();
      const rows = (await sql`SELECT key, value FROM settings WHERE key = 'team_link' OR key LIKE 'team:%:team_link'`) as { key: string; value: string }[];
      let found: string | null = null;
      // every row is compared, in constant time each
      for (const r of rows) {
        const team = teamOfKey(r.key, "team_link");
        if (team && same(r.value, token) && !found) found = team;
      }
      return found;
    },
    async teamName(team) {
      await init();
      // the first team's old row first: an older deployment writes only that
      const r = ((await sql`SELECT t.name, s.value AS old FROM teams t
        LEFT JOIN settings s ON s.key = 'team_name' AND t.id = ${FIRST_TEAM}
        WHERE t.id = ${team}`) as { name: string; old: string | null }[])[0];
      return r ? (r.old ?? r.name) : null;
    },
    async setTeamName(team, name) {
      await init();
      if (team !== FIRST_TEAM) { await sql`UPDATE teams SET name = ${name} WHERE id = ${team}`; return; }
      await sql.transaction([
        sql`UPDATE teams SET name = ${name} WHERE id = ${team}`,
        sql`INSERT INTO settings (key, value) VALUES ('team_name', ${name}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      ]);
    },
    async lineup(team) { return getSetting(settingKey(team, "lineup")); },
    async setLineup(team, json) { await putSetting(settingKey(team, "lineup"), json); },
    async teamPlays(team) { return idList((await getSetting(settingKey(team, "team_plays"))) ?? undefined); },
    async setTeamPlays(team, ids) { await putSetting(settingKey(team, "team_plays"), JSON.stringify(ids)); },
    async teamLink(team) { return getSetting(settingKey(team, "team_link")); },
    async setTeamLink(team, token) {
      if (token) await putSetting(settingKey(team, "team_link"), token);
      else { await init(); await sql`DELETE FROM settings WHERE key = ${settingKey(team, "team_link")}`; }
    },
    async totpStep(name) {
      await init();
      const v = ((await sql`SELECT value FROM settings WHERE key = ${"totp_step:" + name}`) as { value: string }[])[0]?.value;
      return v ? Number(v) : null;
    },
    async takeTotpStep(name, step) {
      await init();
      // one statement: two requests with the same code can't both get a row back
      const rows = await sql`INSERT INTO settings (key, value) VALUES (${"totp_step:" + name}, ${String(step)})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        WHERE settings.value::bigint < EXCLUDED.value::bigint
        RETURNING key`;
      return rows.length > 0;
    },
    async twoFactor(name) {
      await init();
      const r = ((await sql`SELECT totp_secret, totp_enabled_at IS NOT NULL AS enabled, totp_step, coalesce(cardinality(totp_backup), 0)::int AS backups
        FROM users WHERE name = ${name}`) as { totp_secret: string | null; enabled: boolean; totp_step: number | null; backups: number }[])[0];
      return r ? { secret: r.totp_secret, on: r.enabled, step: r.totp_step, backups: r.backups } : null;
    },
    async setupTwoFactor(name, sealed) {
      await init();
      return ((await sql`UPDATE users SET totp_secret = ${sealed}
        WHERE name = ${name} AND role = 'admin' AND totp_enabled_at IS NULL RETURNING name`) as unknown[]).length > 0;
    },
    async enableTwoFactor(name, sealed, step, backups, expect) {
      await init();
      const rows = (await sql`UPDATE users SET totp_enabled_at = now(), totp_step = ${step}, totp_backup = ${backups}::text[],
          session_version = session_version + 1
        WHERE name = ${name} AND role = 'admin' AND totp_enabled_at IS NULL AND totp_secret = ${sealed}
          AND session_version = ${expect.version}
        RETURNING session_version`) as { session_version: number }[];
      if (rows[0]) return { ok: true, version: rows[0].session_version };
      return (await this.account(name)) ? { ok: false, why: "changed" } : { ok: false, why: "missing" };
    },
    async disableTwoFactor(name, expect) {
      await init();
      const rows = (await sql`UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_step = NULL, totp_backup = NULL,
          session_version = session_version + 1
        WHERE name = ${name} AND totp_enabled_at IS NOT NULL AND session_version = ${expect.version}
        RETURNING session_version`) as { session_version: number }[];
      if (rows[0]) return { ok: true, version: rows[0].session_version };
      return (await this.account(name)) ? { ok: false, why: "changed" } : { ok: false, why: "missing" };
    },
    async takeTwoFactorStep(name, step) {
      await init();
      // one statement: two requests with the same code can't both get a row back
      return ((await sql`UPDATE users SET totp_step = ${step}
        WHERE name = ${name} AND totp_enabled_at IS NOT NULL AND (totp_step IS NULL OR totp_step < ${step})
        RETURNING name`) as unknown[]).length > 0;
    },
    async useBackupCode(name, hash) {
      await init();
      return ((await sql`UPDATE users SET totp_backup = array_remove(totp_backup, ${hash})
        WHERE name = ${name} AND totp_enabled_at IS NOT NULL AND ${hash} = ANY(totp_backup)
        RETURNING name`) as unknown[]).length > 0;
    },

    /* ---------- display names and the club login ----------
       A coach account is in a club by users.club_id, else (accounts from before) by any of
       its teams; its login handles there are coalesce(display_key, name) and name. */
    async displayNames(names) {
      if (!names.length) return {};
      await initNames();
      const rows = (await sql`SELECT name, display_name FROM users WHERE name = ANY(${names}::text[]) AND display_name IS NOT NULL`) as { name: string; display_name: string }[];
      return Object.fromEntries(rows.map(r => [r.name, r.display_name]));
    },
    async loginClubs() {
      await initNames();
      return (await sql`SELECT c.id, c.name, c.country FROM clubs c
        WHERE EXISTS (SELECT 1 FROM users u WHERE u.role IN ('admin', 'player') AND (u.club_id = c.id OR (u.club_id IS NULL AND EXISTS (
          SELECT 1 FROM memberships m JOIN teams t ON t.id = m.team_id WHERE m.name = u.name AND t.club_id = c.id))))
        ORDER BY c.created_at, c.id`) as { id: string; name: string; country: string | null }[];
    },
    async findCoach(club, key) {
      await initNames();
      return ((await sql`SELECT u.name FROM users u
        WHERE u.role IN ('admin', 'player') AND (coalesce(u.display_key, u.name) = ${key} OR u.name = ${key})
          AND (u.club_id = ${club} OR (u.club_id IS NULL AND EXISTS (
            SELECT 1 FROM memberships m JOIN teams t ON t.id = m.team_id WHERE m.name = u.name AND t.club_id = ${club})))
        ORDER BY coalesce(u.display_key, u.name) = ${key} DESC, u.name LIMIT 1`) as { name: string }[])[0]?.name ?? null;
    },
    async addCoach({ name, hash, team, club, display, key }) {
      await initNames();
      // one club at a time (the check below sees every earlier commit), then one statement:
      // the account only if the name is free and no coach of the club has this handle; the
      // membership only for an account this insert made
      const [, , rows] = await sql.transaction([
        sql`SELECT pg_advisory_xact_lock(${NAMES_LOCK}, hashtext(${club ?? ""}))`,
        sql`DELETE FROM memberships WHERE name = ${name} AND NOT EXISTS (SELECT 1 FROM users WHERE name = ${name})`,
        sql`
          WITH made AS (
            INSERT INTO users (name, hash, role, session_version, display_name, display_key, club_id)
            SELECT ${name}::text, ${hash}::text, 'admin', ${firstVersion()}::int, ${display}::text, ${key}::text, ${club}::text
            WHERE ${club}::text IS NULL OR NOT EXISTS (
              SELECT 1 FROM users o WHERE o.role IN ('admin', 'player') AND (coalesce(o.display_key, o.name) = ${key} OR o.name = ${key})
                AND (o.club_id = ${club}::text OR (o.club_id IS NULL AND EXISTS (
                  SELECT 1 FROM memberships m JOIN teams t ON t.id = m.team_id WHERE m.name = o.name AND t.club_id = ${club}::text))))
            ON CONFLICT DO NOTHING RETURNING name, session_version
          ), joined AS (
            INSERT INTO memberships (name, team_id, role) SELECT name, ${team}, 'admin' FROM made ON CONFLICT DO NOTHING
          )
          SELECT session_version FROM made`,
      ]) as [unknown, unknown, { session_version: number }[]];
      if (rows[0]) return { ok: true, version: rows[0].session_version };
      return { ok: false, why: (await this.account(name)) ? "name" : "display" };
    },
    async setDisplayName(name, club, display, key) {
      await initNames();
      let rows: unknown[];
      try {
        [, rows] = await sql.transaction([
          sql`SELECT pg_advisory_xact_lock(${NAMES_LOCK}, hashtext(${club ?? ""}))`,
          sql`UPDATE users SET display_name = ${display}, display_key = ${key}, club_id = coalesce(club_id, ${club}::text)
              WHERE name = ${name} AND role IN ('admin', 'player') AND (${club}::text IS NULL OR NOT EXISTS (
                SELECT 1 FROM users o WHERE o.name <> ${name} AND o.role IN ('admin', 'player')
                  AND (coalesce(o.display_key, o.name) = ${key} OR o.name = ${key})
                  AND (o.club_id = ${club}::text OR (o.club_id IS NULL AND EXISTS (
                    SELECT 1 FROM memberships m JOIN teams t ON t.id = m.team_id WHERE m.name = o.name AND t.club_id = ${club}::text)))))
              RETURNING name`,
        ]) as [unknown, unknown[]];
      } catch (e) {
        if ((e as { code?: string }).code === "23505") return "taken"; // the index backstop
        throw e;
      }
      if (rows.length) return "ok";
      const a = await this.account(name);
      return a && (a.role === "admin" || a.role === "player") ? "taken" : "missing";
    },
  };
}

let chosen: UserStore | null = null;
let seeded: Promise<void> | null = null;

/* Once per process: the first team and its members (migrateTeams). The first time, the old
   shared password becomes daniel's password (an admin in the first team), so nobody has to
   type a password anywhere new. (The old team code row in settings is left alone.)
   An operator account (/platform) is not part of the team: it doesn't count as an account
   here and is never made an admin. */
async function seed(s: UserStore) {
  await s.migrateTeams(); // the first team and its members (teams.ts)
  const pw = process.env.APP_PASSWORD;
  const team = async () => (await s.list()).filter(u => u.role !== OPERATOR);
  if (pw && (await team()).length === 0) await s.add(SEED_NAME, await hashPassword(pw), "admin", FIRST_TEAM);
  // there is always an admin: daniel, if nobody else is
  const all = await team();
  if (!all.some(u => u.role === "admin") && all.some(u => u.name === SEED_NAME)) await s.setRole(SEED_NAME, "admin");
}

export async function usersReady(): Promise<UserStore> {
  const s = (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
  await (seeded ??= seed(s).catch(e => { seeded = null; throw e; }));
  return s;
}
