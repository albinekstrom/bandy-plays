/* Accounts: a name in small letters and a password (scrypt hash).
   Neon when DATABASE_URL is set, otherwise .data/users.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { promisify } from "node:util";
import { NAME_RE } from "./session";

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
  /** The new account's session version, or null if the name is taken. */
  add(name: string, hash: string, role: Role): Promise<number | null>;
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
  /** Deletes the account (name, password hash, role: all we store about a person).
      Refused atomically if it is the last admin, or ("changed") if `expect` no longer fits. */
  remove(name: string, expect?: Expect): Promise<Guarded>;
  /** The team's name (e.g. the club and team), or null before the admin has set one. */
  teamName(): Promise<string | null>;
  setTeamName(name: string): Promise<void>;
  /** The team's lineup as JSON (see lineup.ts), or null before anyone has saved one. */
  lineup(): Promise<string | null>;
  setLineup(json: string): Promise<void>;
  /** The plays the team login may see (ids), as the admin ticked them under "Dela". */
  teamPlays(): Promise<string[]>;
  setTeamPlays(ids: string[]): Promise<void>;
  /** The secret in the team link (/lag/<token>), or null when the team login is closed. */
  teamLink(): Promise<string | null>;
  setTeamLink(token: string | null): Promise<void>;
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
type Rec = { name: string; hash: string; role?: Role; ver?: number; email?: string; emailOk?: string; totp?: string; totpOn?: string; totpStep?: number; backup?: string[] };
const readAll = () => readJson<Rec[]>(FILE, []);
const writeAll = (u: Rec[]) => writeJson(FILE, u);
const readSettings = () => readJson<Record<string, string>>(SETTINGS, {});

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
      if (role !== "admin" && !all.some(x => x.role === "admin" && x.name !== name)) return { ok: false, why: "last-admin" };
      u.role = role; u.ver = (u.ver ?? 0) + 1;
      await writeAll(all);
      return { ok: true, version: u.ver };
    });
  },
  async add(name, hash, role) {
    return locked(FILE, async () => {
      const all = await readAll();
      if (all.some(u => u.name === name)) return null;
      const ver = firstVersion();
      all.push({ name, hash, role, ver });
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
      if (u.role === "admin" && !all.some(x => x.role === "admin" && x.name !== name)) return { ok: false, why: "last-admin" };
      await writeAll(all.filter(x => x.name !== name));
      return { ok: true, version: u.ver ?? 0 };
    });
  },
  async teamName() { return (await readSettings()).teamName ?? null; },
  async setTeamName(name) {
    return locked(SETTINGS, async () => {
      const s = await readSettings();
      s.teamName = name;
      await writeJson(SETTINGS, s);
    });
  },
  async lineup() { return (await readSettings()).lineup ?? null; },
  async setLineup(json) {
    return locked(SETTINGS, async () => {
      const s = await readSettings();
      s.lineup = json;
      await writeJson(SETTINGS, s);
    });
  },
  async teamPlays() { return idList((await readSettings()).teamPlays); },
  async setTeamPlays(ids) {
    return locked(SETTINGS, async () => {
      const s = await readSettings();
      s.teamPlays = JSON.stringify(ids);
      await writeJson(SETTINGS, s);
    });
  },
  async teamLink() { return (await readSettings()).teamLink ?? null; },
  async setTeamLink(token) {
    return locked(SETTINGS, async () => {
      const s = await readSettings();
      if (token) s.teamLink = token; else delete s.teamLink;
      await writeJson(SETTINGS, s);
    });
  },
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
};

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
  })().catch(e => { ready = null; throw e; }));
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
              AND (${role} = 'admin' OR EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND name <> ${name}))
            RETURNING session_version`,
      ]) as [unknown, { session_version: number }[]];
      if (rows[0]) return { ok: true, version: rows[0].session_version };
      const a = await this.account(name);
      if (!a) return { ok: false, why: "missing" };
      return a.role === role ? { ok: true, version: a.version } : { ok: false, why: "last-admin" };
    },
    async add(name, hash, role) {
      await init();
      return ((await sql`INSERT INTO users (name, hash, role, session_version) VALUES (${name}, ${hash}, ${role}, ${firstVersion()}) ON CONFLICT DO NOTHING RETURNING session_version`) as { session_version: number }[])[0]?.session_version ?? null;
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
              AND (role <> 'admin' OR EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND name <> ${name}))
            RETURNING session_version`,
      ]) as [unknown, { session_version: number }[]];
      if (rows[0]) return { ok: true, version: rows[0].session_version };
      const a = await this.account(name);
      if (!a) return { ok: false, why: "missing" };
      return expect && (a.version !== expect.version || (expect.role && a.role !== expect.role)) ? { ok: false, why: "changed" } : { ok: false, why: "last-admin" };
    },
    async teamName() { await init(); return ((await sql`SELECT value FROM settings WHERE key = 'team_name'`) as { value: string }[])[0]?.value ?? null; },
    async setTeamName(name) {
      await init();
      await sql`INSERT INTO settings (key, value) VALUES ('team_name', ${name}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    },
    async lineup() { await init(); return ((await sql`SELECT value FROM settings WHERE key = 'lineup'`) as { value: string }[])[0]?.value ?? null; },
    async setLineup(json) {
      await init();
      await sql`INSERT INTO settings (key, value) VALUES ('lineup', ${json}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    },
    async teamPlays() { await init(); return idList(((await sql`SELECT value FROM settings WHERE key = 'team_plays'`) as { value: string }[])[0]?.value); },
    async setTeamPlays(ids) {
      await init();
      await sql`INSERT INTO settings (key, value) VALUES ('team_plays', ${JSON.stringify(ids)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    },
    async teamLink() { await init(); return ((await sql`SELECT value FROM settings WHERE key = 'team_link'`) as { value: string }[])[0]?.value ?? null; },
    async setTeamLink(token) {
      await init();
      if (token) await sql`INSERT INTO settings (key, value) VALUES ('team_link', ${token}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
      else await sql`DELETE FROM settings WHERE key = 'team_link'`;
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
  };
}

let chosen: UserStore | null = null;
let seeded: Promise<void> | null = null;

/* The first time, the old shared password becomes daniel's password, so nobody has
   to type a password anywhere new. (The old team code row in settings is left alone.)
   An operator account (/platform) is not part of the team: it doesn't count as an account
   here and is never made an admin. */
async function seed(s: UserStore) {
  const pw = process.env.APP_PASSWORD;
  const team = async () => (await s.list()).filter(u => u.role !== OPERATOR);
  if (pw && (await team()).length === 0) await s.add(SEED_NAME, await hashPassword(pw), "admin");
  // there is always an admin: daniel, if nobody else is
  const all = await team();
  if (!all.some(u => u.role === "admin") && all.some(u => u.name === SEED_NAME)) await s.setRole(SEED_NAME, "admin");
}

export async function usersReady(): Promise<UserStore> {
  const s = (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
  await (seeded ??= seed(s).catch(e => { seeded = null; throw e; }));
  return s;
}
