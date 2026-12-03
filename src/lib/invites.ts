/* Invites for trainers: a one-time link (/inbjudan/<token>) that lets someone make his own
   account, an admin in the inviting trainer's team (team_id; null = the first team, for
   invites from before teams). Valid for INVITE_DAYS, used once, can be withdrawn.
   Only a hash of the token is stored; the link is shown once, when it is made.
   Neon when DATABASE_URL is set, otherwise .data/invites.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { FIRST_TEAM } from "./teams";

export const INVITE_DAYS = 7;
export const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{20,40}$/;

export type Invite = { id: string; createdBy: string; createdAt: string; expiresAt: string };
type Rec = Invite & { hash: string; usedAt?: string; usedBy?: string; teamId?: string };

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(18).toString("base64url");

interface InviteStore {
  /** A new invite into `team`; the token is returned only here. */
  create(createdBy: string, team: string): Promise<Invite & { token: string }>;
  /** The team's invites not yet used and not expired, newest first. */
  pending(team: string): Promise<Invite[]>;
  /** The team of a pending invite (for showing the page; use() decides), or null. */
  valid(token: string): Promise<string | null>;
  /** Take the invite, atomically: its id and team, or null if it is used, expired, withdrawn or unknown. */
  use(token: string, by: string): Promise<{ id: string; team: string } | null>;
  /** Give a taken invite back (the account could not be made). */
  release(id: string): Promise<void>;
  /** Withdraw one of the team's invites. */
  withdraw(id: string, team: string): Promise<void>;
}

const FILE = join(process.cwd(), ".data", "invites.json");
const readAll = () => readJson<Rec[]>(FILE, []);
const open = (r: Rec, now = Date.now()) => !r.usedAt && Date.parse(r.expiresAt) > now;
const teamOf = (r: Rec) => r.teamId ?? FIRST_TEAM;
const pub = ({ id, createdBy, createdAt, expiresAt }: Rec): Invite => ({ id, createdBy, createdAt, expiresAt });
const expiry = () => new Date(Date.now() + INVITE_DAYS * 86400_000).toISOString();

const fileStore: InviteStore = {
  create(createdBy, team) {
    return locked(FILE, async () => {
      const token = newToken();
      const r: Rec = { id: randomUUID(), hash: tokenHash(token), createdBy, createdAt: new Date().toISOString(), expiresAt: expiry(), teamId: team };
      // used and expired invites are kept a while for the record, then dropped
      const keep = (await readAll()).filter(x => Date.parse(x.expiresAt) > Date.now() - 30 * 86400_000);
      await writeJson(FILE, [...keep, r]);
      return { ...pub(r), token };
    });
  },
  async pending(team) { return (await readAll()).filter(r => open(r) && teamOf(r) === team).map(pub).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); },
  async valid(token) {
    const h = tokenHash(token);
    const r = (await readAll()).find(x => x.hash === h && open(x));
    return r ? teamOf(r) : null;
  },
  use(token, by) {
    return locked(FILE, async () => {
      const all = await readAll(), h = tokenHash(token);
      const r = all.find(x => x.hash === h && open(x));
      if (!r) return null;
      r.usedAt = new Date().toISOString(); r.usedBy = by;
      await writeJson(FILE, all);
      return { id: r.id, team: teamOf(r) };
    });
  },
  release(id) {
    return locked(FILE, async () => {
      const all = await readAll();
      const r = all.find(x => x.id === id);
      if (!r) return;
      delete r.usedAt; delete r.usedBy;
      await writeJson(FILE, all);
    });
  },
  withdraw(id, team) {
    return locked(FILE, async () => { await writeJson(FILE, (await readAll()).filter(x => !(x.id === id && teamOf(x) === team))); });
  },
};

type Row = { id: string; created_by: string; created_at: string | Date; expires_at: string | Date };
const toInvite = (r: Row): Invite => ({ id: r.id, createdBy: r.created_by, createdAt: new Date(r.created_at).toISOString(), expiresAt: new Date(r.expires_at).toISOString() });
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

function neonStore(url: string): InviteStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // a new table, then one new column (team_id; null = the first team)
  const init = () => (ready ??= (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS invites (
        id uuid PRIMARY KEY,
        token_hash text NOT NULL UNIQUE,
        created_by text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        used_at timestamptz,
        used_by text
      )`;
    await sql`ALTER TABLE invites ADD COLUMN IF NOT EXISTS team_id text`;
  })().catch(e => { ready = null; throw e; }));
  return {
    async create(createdBy, team) {
      await init();
      const token = newToken();
      await sql`DELETE FROM invites WHERE expires_at < now() - interval '30 days'`;
      const rows = (await sql`
        INSERT INTO invites (id, token_hash, created_by, expires_at, team_id)
        VALUES (${randomUUID()}, ${tokenHash(token)}, ${createdBy}, now() + make_interval(days => ${INVITE_DAYS}::int), ${team})
        RETURNING id, created_by, created_at, expires_at`) as Row[];
      return { ...toInvite(rows[0]), token };
    },
    async pending(team) {
      await init();
      return ((await sql`SELECT id, created_by, created_at, expires_at FROM invites
        WHERE used_at IS NULL AND expires_at > now() AND coalesce(team_id, ${FIRST_TEAM}) = ${team} ORDER BY created_at DESC`) as Row[]).map(toInvite);
    },
    async valid(token) {
      await init();
      const r = ((await sql`SELECT coalesce(team_id, ${FIRST_TEAM}) AS team FROM invites
        WHERE token_hash = ${tokenHash(token)} AND used_at IS NULL AND expires_at > now()`) as { team: string }[])[0];
      return r?.team ?? null;
    },
    async use(token, by) {
      await init();
      // one statement: two people with the same link can't both get in
      const rows = (await sql`UPDATE invites SET used_at = now(), used_by = ${by}
        WHERE token_hash = ${tokenHash(token)} AND used_at IS NULL AND expires_at > now()
        RETURNING id, coalesce(team_id, ${FIRST_TEAM}) AS team`) as { id: string; team: string }[];
      return rows[0] ? { id: rows[0].id, team: rows[0].team } : null;
    },
    async release(id) {
      if (!isUuid(id)) return;
      await init();
      await sql`UPDATE invites SET used_at = NULL, used_by = NULL WHERE id = ${id}`;
    },
    async withdraw(id, team) {
      if (!isUuid(id)) return;
      await init();
      await sql`DELETE FROM invites WHERE id = ${id} AND coalesce(team_id, ${FIRST_TEAM}) = ${team}`;
    },
  };
}

let chosen: InviteStore | null = null;
export function invites(): InviteStore {
  return (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
}
