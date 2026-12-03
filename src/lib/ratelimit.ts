/* Attempt counters for login, codes, invites, the team link and password checks.
   Neon when DATABASE_URL is set, otherwise .data/attempts.json (dev only),
   so it works on Vercel without new infrastructure.

   A key (e.g. "login:pair:erik:<ip hash>") may fail `limit` times; after that it is locked
   for 1 min, then 2, 4, 8 ... up to the guard's `maxLock` (backoff). Attempts while locked
   are refused without checking the secret and are not counted. A key's count starts over
   only after `window` without a counted attempt, and the window is longer than the longest
   lock, so a patient guesser keeps the long lock instead of starting over:
   - STRICT (one account's secret): remembered a day, locks up to 4 h. A guesser who never
     stops gets `limit` + ~13 tries on the first day and ~6 a day after that, per key.
   - SHORT (the default; shared or burst keys: an IP, comments): 15 min, as before.
   - CEILING (the per-name ceiling below): remembered a day, but locks at most 15 min.

   Accounts (accountGuards): the lock that a guesser runs into is per name AND IP (STRICT),
   so a stranger failing on purpose can't lock the owner out from elsewhere; a much higher
   ceiling per name (from anywhere) caps guessing spread over many IPs. The ceiling locks
   the owner out too, whatever his IP, so its lock is short (CEILING): a distributed guesser
   gets more tries (300 a day, then ~4 an hour, instead of 100 and then ~6 a day), and in
   exchange anyone who trips the ceiling on purpose shuts the owner out for at most 15 min
   after he stops, not 4 h. While such an attack goes on the owner may still be refused.

   Count first: every attempt is counted atomically BEFORE the secret is checked (one SQL
   statement per key, or one locked read-modify-write in the file store), so parallel
   requests cannot all get a guess before the first failure is recorded. A successful
   attempt is then taken back: the keys named in passed() are forgotten, the others (shared
   keys, the per-name ceiling) only lose this one attempt. */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { createHmac } from "node:crypto";
import { join } from "node:path";
import { headers } from "next/headers";
import { readJson, writeJson, locked } from "./jsonfile";

const MIN = 60, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** How long a key's failures count (since its latest counted attempt), and its longest lock. */
export type Policy = { window: number; maxLock: number };
export const SHORT: Policy = { window: 15 * MIN, maxLock: 15 * MIN };
export const STRICT: Policy = { window: DAY, maxLock: 4 * HOUR };
export const CEILING: Policy = { window: DAY, maxLock: 15 * MIN };
const KEEP = DAY; // the longest window: older records are deleted

export const LIMITS = {
  /** per account name and IP: a person mistyping */
  name: 5,
  /** per account name from anywhere: only a guesser with many IPs gets near it (short lock: CEILING) */
  nameAll: 300,
  /** per IP: a whole team can sit behind one rink wifi */
  ip: 20,
} as const;

type Rec = { fails: number; last: number }; // last = unix seconds of the latest counted attempt

/** Seconds left of the lock, 0 when free. Pure, so it can be tested. */
export function lockLeft(r: Rec | null | undefined, limit: number, now = Date.now() / 1000, policy: Policy = SHORT) {
  if (!r || now - r.last > policy.window || r.fails < limit) return 0;
  const lock = Math.min(MIN * 2 ** Math.min(r.fails - limit, 30), policy.maxLock); // exponent capped: a count kept for months must not overflow (SQL float8)
  return Math.max(0, Math.ceil(r.last + lock - now));
}

/** A key, its limit and how it is remembered (SHORT unless given). */
export type Guard = { key: string; limit: number } & Partial<Policy>;
const policyOf = (g: Guard): Policy => ({ window: g.window ?? SHORT.window, maxLock: g.maxLock ?? SHORT.maxLock });

/** The guards for guessing one account's secret from one caller (`ip` from clientKey()):
    the caller's IP over all names, this name from this IP (the lock a guesser meets), and
    this name from anywhere (a high ceiling). Pass `forget` to passed() on success: the pair
    is forgotten, the IP and the ceiling only lose this one attempt, so one good login
    can't reset a guessing run. */
export function accountGuards(scope: string, name: string, ip: string): { guards: Guard[]; forget: string[] } {
  const pair = `${scope}:pair:${name}:${ip}`;
  return {
    guards: [
      { key: `${scope}:ip:${ip}`, limit: LIMITS.ip },
      { key: pair, limit: LIMITS.name, ...STRICT },
      { key: `${scope}:name:${name}`, limit: LIMITS.nameAll, ...CEILING }, // also hits the owner: short lock
    ],
    forget: [pair],
  };
}

/** The guards for a second factor or a current-password check: only someone who already
    has the password (or the session) gets here, so the name alone is locked, strictly. */
export function ownerGuards(scope: string, name: string, ip?: string): { guards: Guard[]; forget: string[] } {
  const key = `${scope}:name:${name}`;
  return {
    guards: [...(ip ? [{ key: `${scope}:ip:${ip}`, limit: LIMITS.ip }] : []), { key, limit: LIMITS.name, ...STRICT }],
    forget: [key],
  };
}

interface AttemptStore {
  /** Atomically: refuse a locked key (not counted), else count one attempt.
      Seconds to wait when refused, 0 when counted. */
  take(g: Guard): Promise<number>;
  /** Take one counted attempt back (it succeeded, or another key refused it). */
  giveBack(keys: string[]): Promise<void>;
  clear(keys: string[]): Promise<void>;
  /** A fixed window (see quota()): count one more use of `key`, atomically; a window older
      than `window` seconds starts over at 1. The count in the current window. */
  count(key: string, window: number): Promise<number>;
}

const FILE = join(process.cwd(), ".data", "attempts.json");
const readAll = () => readJson<Record<string, Rec>>(FILE, {});

const fileStore: AttemptStore = {
  take(g) {
    const { key, limit } = g, policy = policyOf(g);
    return locked(FILE, async () => {
      const all = await readAll(), now = Date.now() / 1000;
      const wait = lockLeft(all[key], limit, now, policy);
      if (!wait) {
        const r = all[key];
        all[key] = r && now - r.last <= policy.window ? { fails: r.fails + 1, last: now } : { fails: 1, last: now };
      }
      for (const k of Object.keys(all)) if (now - all[k].last > KEEP) delete all[k];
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
  count(key, window) {
    return locked(FILE, async () => {
      const all = await readAll(), now = Date.now() / 1000;
      const r = all[key];
      // here `last` is when the window started, not the latest use
      all[key] = r && now - r.last < window ? { fails: r.fails + 1, last: r.last } : { fails: 1, last: now };
      for (const k of Object.keys(all)) if (now - all[k].last > KEEP) delete all[k];
      await writeJson(FILE, all);
      return all[key].fails;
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
    async take(g) {
      const { key, limit } = g, { window, maxLock } = policyOf(g);
      await init();
      // One statement, so concurrent attempts on a key are counted one after the other
      // (row lock). The SET expressions see the old row: an expired count starts over at 1,
      // a locked key (lockLeft() in SQL) keeps its count and time, otherwise one more.
      const rows = (await sql`
        INSERT INTO auth_attempts AS a (key, fails, last_fail) VALUES (${key}, 1, now())
        ON CONFLICT (key) DO UPDATE SET
          fails = CASE
            WHEN a.last_fail < now() - make_interval(secs => ${window}::float8) THEN 1
            WHEN a.fails >= ${limit}::int AND a.last_fail + make_interval(secs => least(60 * power(2::float8, least(a.fails - ${limit}::int, 30)::float8), ${maxLock}::float8)) > now() THEN a.fails
            ELSE a.fails + 1 END,
          last_fail = CASE
            WHEN a.last_fail < now() - make_interval(secs => ${window}::float8) THEN now()
            WHEN a.fails >= ${limit}::int AND a.last_fail + make_interval(secs => least(60 * power(2::float8, least(a.fails - ${limit}::int, 30)::float8), ${maxLock}::float8)) > now() THEN a.last_fail
            ELSE now() END
        RETURNING fails, extract(epoch FROM last_fail)::float8 AS last, (last_fail = now()) AS counted`) as
        { fails: number; last: number; counted: boolean }[];
      await sql`DELETE FROM auth_attempts WHERE last_fail < now() - make_interval(secs => ${KEEP}::float8)`; // kept at most a day
      const r = rows[0];
      return r.counted ? 0 : Math.max(1, lockLeft(r, limit, Date.now() / 1000, { window, maxLock }));
    },
    async giveBack(keys) {
      await init();
      await sql`UPDATE auth_attempts SET fails = greatest(fails - 1, 0) WHERE key = ANY(${keys})`;
    },
    async clear(keys) { await init(); await sql`DELETE FROM auth_attempts WHERE key = ANY(${keys})`; },
    async count(key, window) {
      await init();
      // one statement per key (row lock); last_fail holds the window's start for these keys
      const rows = (await sql`
        INSERT INTO auth_attempts AS a (key, fails, last_fail) VALUES (${key}, 1, now())
        ON CONFLICT (key) DO UPDATE SET
          fails = CASE WHEN a.last_fail <= now() - make_interval(secs => ${window}::float8) THEN 1 ELSE a.fails + 1 END,
          last_fail = CASE WHEN a.last_fail <= now() - make_interval(secs => ${window}::float8) THEN now() ELSE a.last_fail END
        RETURNING fails`) as { fails: number }[];
      return rows[0].fails;
    },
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

/** A quota, not a failure count: at most `max` uses of `key` in a fixed window of `window`
    seconds (default 15 min) from the window's first use; then refused until the window
    ends, however often it is tried (refused uses are counted but don't extend the window).
    Its keys are separate from gate()'s: use a prefix of its own. true: allowed now. */
export async function quota(key: string, max: number, window = 15 * MIN): Promise<boolean> {
  return (await attempts().count(key, window)) <= max;
}

/** Forget the per-name counts of an account (when the account is removed). Per name+IP
    pairs are left to expire (a day). */
export async function forgetName(name: string) {
  await attempts().clear(["login:name:" + name, "pw:name:" + name, "totp:name:" + name, "reset:mail:" + name, "email:mail:" + name]);
}
