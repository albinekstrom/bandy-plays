/* Invites for trainers: a one-time link (/inbjudan/<token>) that lets someone make his own
   account, an admin in the team. Valid for INVITE_DAYS, used once, can be withdrawn.
   Only a hash of the token is stored; the link is shown once, when it is made.
   Neon when DATABASE_URL is set, otherwise .data/invites.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";

export const INVITE_DAYS = 7;
export const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{20,40}$/;

export type Invite = { id: string; createdBy: string; createdAt: string; expiresAt: string };
type Rec = Invite & { hash: string; usedAt?: string; usedBy?: string };

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(18).toString("base64url");

interface InviteStore {
  /** A new invite; the token is returned only here. */
  create(createdBy: string): Promise<Invite & { token: string }>;
  /** Invites not yet used and not expired, newest first. */
  pending(): Promise<Invite[]>;
  /** Is the token a pending invite (for showing the page; use() decides)? */
  valid(token: string): Promise<boolean>;
  /** Take the invite, atomically: its id, or null if it is used, expired, withdrawn or unknown. */
  use(token: string, by: string): Promise<string | null>;
  /** Give a taken invite back (the account could not be made). */
  release(id: string): Promise<void>;
  withdraw(id: string): Promise<void>;
}

const FILE = join(process.cwd(), ".data", "invites.json");
const readAll = () => readJson<Rec[]>(FILE, []);
const open = (r: Rec, now = Date.now()) => !r.usedAt && Date.parse(r.expiresAt) > now;
const pub = ({ id, createdBy, createdAt, expiresAt }: Rec): Invite => ({ id, createdBy, createdAt, expiresAt });
const expiry = () => new Date(Date.now() + INVITE_DAYS * 86400_000).toISOString();

const fileStore: InviteStore = {
  create(createdBy) {
    return locked(FILE, async () => {
      const token = newToken();
      const r: Rec = { id: randomUUID(), hash: tokenHash(token), createdBy, createdAt: new Date().toISOString(), expiresAt: expiry() };
      // used and expired invites are kept a while for the record, then dropped
      const keep = (await readAll()).filter(x => Date.parse(x.expiresAt) > Date.now() - 30 * 86400_000);
      await writeJson(FILE, [...keep, r]);
      return { ...pub(r), token };
    });
  },
  async pending() { return (await readAll()).filter(r => open(r)).map(pub).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); },
  async valid(token) { const h = tokenHash(token); return (await readAll()).some(r => r.hash === h && open(r)); },
  use(token, by) {
    return locked(FILE, async () => {
      const all = await readAll(), h = tokenHash(token);
      const r = all.find(x => x.hash === h && open(x));
      if (!r) return null;
      r.usedAt = new Date().toISOString(); r.usedBy = by;
      await writeJson(FILE, all);
      return r.id;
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
  withdraw(id) {
    return locked(FILE, async () => { await writeJson(FILE, (await readAll()).filter(x => x.id !== id)); });
  },
};

type Row = { id: string; created_by: string; created_at: string | Date; expires_at: string | Date };
const toInvite = (r: Row): Invite => ({ id: r.id, createdBy: r.created_by, createdAt: new Date(r.created_at).toISOString(), expiresAt: new Date(r.expires_at).toISOString() });
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

function neonStore(url: string): InviteStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // a new table only: nothing existing changes
  const init = () => (ready ??= sql`
    CREATE TABLE IF NOT EXISTS invites (
      id uuid PRIMARY KEY,
      token_hash text NOT NULL UNIQUE,
      created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      used_by text
    )`.catch(e => { ready = null; throw e; }));
  return {
    async create(createdBy) {
      await init();
      const token = newToken();
      await sql`DELETE FROM invites WHERE expires_at < now() - interval '30 days'`;
      const rows = (await sql`
        INSERT INTO invites (id, token_hash, created_by, expires_at)
        VALUES (${randomUUID()}, ${tokenHash(token)}, ${createdBy}, now() + make_interval(days => ${INVITE_DAYS}::int))
        RETURNING id, created_by, created_at, expires_at`) as Row[];
      return { ...toInvite(rows[0]), token };
    },
    async pending() {
      await init();
      return ((await sql`SELECT id, created_by, created_at, expires_at FROM invites WHERE used_at IS NULL AND expires_at > now() ORDER BY created_at DESC`) as Row[]).map(toInvite);
    },
    async valid(token) {
      await init();
      return ((await sql`SELECT 1 FROM invites WHERE token_hash = ${tokenHash(token)} AND used_at IS NULL AND expires_at > now()`) as unknown[]).length > 0;
    },
    async use(token, by) {
      await init();
      // one statement: two people with the same link can't both get in
      const rows = (await sql`UPDATE invites SET used_at = now(), used_by = ${by}
        WHERE token_hash = ${tokenHash(token)} AND used_at IS NULL AND expires_at > now() RETURNING id`) as { id: string }[];
      return rows[0]?.id ?? null;
    },
    async release(id) {
      if (!isUuid(id)) return;
      await init();
      await sql`UPDATE invites SET used_at = NULL, used_by = NULL WHERE id = ${id}`;
    },
    async withdraw(id) {
      if (!isUuid(id)) return;
      await init();
      await sql`DELETE FROM invites WHERE id = ${id}`;
    },
  };
}

let chosen: InviteStore | null = null;
export function invites(): InviteStore {
  return (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
}
