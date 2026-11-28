/* Attempt counters for login, sign-up (team code) and password checks.
   Neon when DATABASE_URL is set, otherwise .data/attempts.json (dev only),
   so it works on Vercel without new infrastructure.

   A key (e.g. "login:name:erik" or "login:ip:<hash>") may fail `limit` times
   within WINDOW; after that it is locked for 1 min, then 2, 4, 8, at most 15
   (backoff). Attempts while locked are refused without checking the password
   and are not counted, so a locked key frees itself.

   Count first: every attempt is counted atomically BEFORE the password is
   checked (one SQL statement per key, or one locked read-modify-write in the
   file store), so parallel requests cannot all get a guess before the first
   failure is recorded. A successful attempt is then taken back: the account
   name's count is forgotten, a shared key (the IP) only loses this one attempt. */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { createHmac } from "node:crypto";
import { join } from "node:path";
import { headers } from "next/headers";
import { readJson, writeJson, locked } from "./jsonfile";

const WINDOW = 15 * 60; // seconds: a failure older than this starts the count over
const MAX_LOCK = 15 * 60;

export const LIMITS = {
  /** per account name: a person mistyping */
  name: 5,
  /** per IP: a whole team can sit behind one rink wifi */
  ip: 20,
} as const;

export const TOO_MANY = "För många försök. Vänta en stund och försök igen.";

type Rec = { fails: number; last: number }; // last = unix seconds of the latest counted attempt

/** Seconds left of the lock, 0 when free. Pure, so it can be tested. */
export function lockLeft(r: Rec | null | undefined, limit: number, now = Date.now() / 1000) {
  if (!r || now - r.last > WINDOW || r.fails < limit) return 0;
  const lock = Math.min(60 * 2 ** (r.fails - limit), MAX_LOCK);
  return Math.max(0, Math.ceil(r.last + lock - now));
}

export type Guard = { key: string; limit: number };

interface AttemptStore {
  /** Atomically: refuse a locked key (not counted), else count one attempt.
      Seconds to wait when refused, 0 when counted. */
  take(g: Guard): Promise<number>;
  /** Take one counted attempt back (it succeeded, or another key refused it). */
  giveBack(keys: string[]): Promise<void>;
  clear(keys: string[]): Promise<void>;
}

const FILE = join(process.cwd(), ".data", "attempts.json");
const readAll = () => readJson<Record<string, Rec>>(FILE, {});

const fileStore: AttemptStore = {
  take({ key, limit }) {
    return locked(FILE, async () => {
      const all = await readAll(), now = Date.now() / 1000;
      const wait = lockLeft(all[key], limit, now);
      if (!wait) {
        const r = all[key];
        all[key] = r && now - r.last <= WINDOW ? { fails: r.fails + 1, last: now } : { fails: 1, last: now };
      }
      for (const k of Object.keys(all)) if (now - all[k].last > WINDOW) delete all[k];
      await writeJson(FILE, all);
      return wait;
    });
  },
  giveBack(keys) {
    return locked(FILE, async () => {
      const all = await readAll();
      if (!keys.some(k => k in all)) return;
      for (const k of keys) if (all[k]) all[k].fails = Math.max(0, all[k].fails - 1);
      await writeJson(FILE, all);
    });
  },
  clear(keys) {
    return locked(FILE, async () => {
      const all = await readAll();
      if (!keys.some(k => k in all)) return;
      for (const k of keys) delete all[k];
      await writeJson(FILE, all);
    });
  },
};

function neonStore(url: string): AttemptStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  const init = () => (ready ??= sql`
    CREATE TABLE IF NOT EXISTS auth_attempts (
      key text PRIMARY KEY,
      fails integer NOT NULL,
      last_fail timestamptz NOT NULL
    )`.catch(e => { ready = null; throw e; }));
  return {
    async take({ key, limit }) {
      await init();
      // One statement, so concurrent attempts on a key are counted one after the other
      // (row lock). The SET expressions see the old row: an expired count starts over at 1,
      // a locked key (lockLeft() in SQL) keeps its count and time, otherwise one more.
      const rows = (await sql`
        INSERT INTO auth_attempts AS a (key, fails, last_fail) VALUES (${key}, 1, now())
        ON CONFLICT (key) DO UPDATE SET
          fails = CASE
            WHEN a.last_fail < now() - make_interval(secs => ${WINDOW}::float8) THEN 1
            WHEN a.fails >= ${limit}::int AND a.last_fail + make_interval(secs => least(60 * power(2::float8, (a.fails - ${limit}::int)::float8), ${MAX_LOCK}::float8)) > now() THEN a.fails
            ELSE a.fails + 1 END,
          last_fail = CASE
            WHEN a.last_fail < now() - make_interval(secs => ${WINDOW}::float8) THEN now()
            WHEN a.fails >= ${limit}::int AND a.last_fail + make_interval(secs => least(60 * power(2::float8, (a.fails - ${limit}::int)::float8), ${MAX_LOCK}::float8)) > now() THEN a.last_fail
            ELSE now() END
        RETURNING fails, extract(epoch FROM last_fail)::float8 AS last, (last_fail = now()) AS counted`) as
        { fails: number; last: number; counted: boolean }[];
      await sql`DELETE FROM auth_attempts WHERE last_fail < now() - interval '1 day'`; // kept at most a day
      const r = rows[0];
      return r.counted ? 0 : Math.max(1, lockLeft(r, limit));
    },
    async giveBack(keys) {
      await init();
      await sql`UPDATE auth_attempts SET fails = greatest(fails - 1, 0) WHERE key = ANY(${keys})`;
    },
    async clear(keys) { await init(); await sql`DELETE FROM auth_attempts WHERE key = ANY(${keys})`; },
  };
}

let chosen: AttemptStore | null = null;
const attempts = () => (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);

/** An IP address as a keyed hash (HMAC-SHA256, key derived from AUTH_SECRET for this use
    only): enough to tell callers apart, and without the secret it cannot be reversed by
    trying every IPv4 address. Stored at most a day. */
export function ipHash(ip: string) {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must be set (32+ chars)");
  const key = createHmac("sha256", secret).update("bandy-plays:ratelimit-ip").digest();
  return createHmac("sha256", key).update(ip).digest("hex").slice(0, 32);
}

/** The caller's IP, as a keyed hash. */
export async function clientKey() {
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0].trim() || h.get("x-real-ip") || "local";
  return ipHash(ip);
}

/** Count one attempt on every key BEFORE the secret is checked. `wait` > 0: refused (some
    key is locked, nothing stays counted), check nothing. Otherwise check it; a failure is
    already counted, a success calls `passed`. */
export async function gate(guards: Guard[]) {
  const store = attempts();
  const taken: string[] = [];
  let wait = 0;
  for (const g of guards) {
    wait = await store.take(g);
    if (wait) break;
    taken.push(g.key);
  }
  if (wait && taken.length) await store.giveBack(taken); // refused: undo what was counted
  return {
    /** seconds until the next try is allowed, 0 if allowed now */
    wait,
    /** The attempt succeeded: forget these keys (e.g. the account name) and take the attempt
        back from the others (the shared IP), which keep their earlier failures. */
    async passed(forget: string[]) {
      if (forget.length) await store.clear(forget);
      const rest = taken.filter(k => !forget.includes(k));
      if (rest.length) await store.giveBack(rest);
    },
  };
}

/** Forget everything about an account name (when the account is removed). */
export async function forgetName(name: string) {
  await attempts().clear(["login:name:" + name, "pw:name:" + name]);
}
