/* Two things the operator sees and sets on an account (/platform/konton), kept apart from
   users.ts: two new nullable columns on `users` (file store: two fields on the record).
   - last_login_at: set whenever a coaches' session is issued (startSession: a password login,
     the code step, the team link, an invite, a reset, a re-issue after a password change).
   - locked_at: a locked account can't sign in (coachLogin, startSession refuse it) and locking
     ends its sessions (session_version bump in the same statement). Never the operator.
   Neon when DATABASE_URL is set, otherwise .data/users.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { usersReady, OPERATOR, type Role } from "./users";

export interface AccountFlags {
  /** Is the account locked? (false for an unknown name) */
  locked(name: string): Promise<boolean>;
  /** Lock it and end its sessions. false: no such account, the operator, or locked already. */
  lock(name: string): Promise<boolean>;
  /** false: no such account, the operator, or not locked. Sessions stay ended. */
  unlock(name: string): Promise<boolean>;
  /** Record a sign-in now. */
  touch(name: string): Promise<void>;
  /** Last sign-in and lock time of every account, by name (ISO strings or null). */
  all(): Promise<Map<string, { lastLogin: string | null; lockedAt: string | null }>>;
}

/* ---------- file store: the same file and lock as users.ts; other fields are kept ---------- */
const FILE = join(process.cwd(), ".data", "users.json");
type Rec = { name: string; role?: Role; ver?: number; lastLogin?: string; lockedAt?: string };
const change = (name: string, fn: (u: Rec) => boolean) => locked(FILE, async () => {
  const all = await readJson<Rec[]>(FILE, []);
  const u = all.find(x => x.name === name);
  if (!u || !fn(u)) return false;
  await writeJson(FILE, all);
  return true;
});

const fileStore: AccountFlags = {
  async locked(name) { return !!(await readJson<Rec[]>(FILE, [])).find(x => x.name === name)?.lockedAt; },
  lock(name) {
    return change(name, u => {
      if (u.role === OPERATOR || u.lockedAt) return false;
      u.lockedAt = new Date().toISOString(); u.ver = (u.ver ?? 0) + 1;
      return true;
    });
  },
  unlock(name) {
    return change(name, u => {
      if (u.role === OPERATOR || !u.lockedAt) return false;
      delete u.lockedAt;
      return true;
    });
  },
  async touch(name) { await change(name, u => { u.lastLogin = new Date().toISOString(); return true; }); },
  async all() {
    return new Map((await readJson<Rec[]>(FILE, [])).map(u => [u.name, { lastLogin: u.lastLogin ?? null, lockedAt: u.lockedAt ?? null }]));
  },
};

// serialises init() across concurrent cold starts (users.ts: 7_331_001/2, plans.ts: 7_331_004)
const INIT_LOCK = 7_331_005;

function neonStore(url: string): AccountFlags {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // two new nullable columns on users (after users.ts has made the table), in one transaction
  // behind a lock so concurrent cold starts don't collide in the catalog
  const init = () => (ready ??= (async () => {
    await usersReady();
    await sql.transaction([
      sql`SELECT pg_advisory_xact_lock(${INIT_LOCK})`,
      sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at timestamptz`,
      sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_at timestamptz`,
    ]);
  })().catch(e => { ready = null; throw e; }));
  const iso = (v: string | Date | null) => (v ? new Date(v).toISOString() : null);
  return {
    async locked(name) {
      await init();
      return ((await sql`SELECT 1 FROM users WHERE name = ${name} AND locked_at IS NOT NULL`) as unknown[]).length > 0;
    },
    async lock(name) {
      await init();
      // one statement: locked and every session ended together
      return ((await sql`UPDATE users SET locked_at = now(), session_version = session_version + 1
        WHERE name = ${name} AND role <> ${OPERATOR} AND locked_at IS NULL RETURNING name`) as unknown[]).length > 0;
    },
    async unlock(name) {
      await init();
      return ((await sql`UPDATE users SET locked_at = NULL
        WHERE name = ${name} AND role <> ${OPERATOR} AND locked_at IS NOT NULL RETURNING name`) as unknown[]).length > 0;
    },
    async touch(name) {
      await init();
      await sql`UPDATE users SET last_login_at = now() WHERE name = ${name}`;
    },
    async all() {
      await init();
      const rows = (await sql`SELECT name, last_login_at, locked_at FROM users`) as { name: string; last_login_at: string | Date | null; locked_at: string | Date | null }[];
      return new Map(rows.map(r => [r.name, { lastLogin: iso(r.last_login_at), lockedAt: iso(r.locked_at) }]));
    },
  };
}

let chosen: AccountFlags | null = null;
export const accountFlags = () => (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
