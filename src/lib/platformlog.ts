/* The /platform audit log: every sign-in attempt that was checked (ok or not, and why), sign-out
   and action. Attempts the rate limiter refused write nothing, so a flood can't grow the
   table or push real events out of the page's last 50 (platform.ts signInLogEntry). A typed
   name is kept only when it is the operator's; anything else is "other".
   Append-only: nothing here updates or deletes. IPs only as the rate limiter's keyed hash
   (ratelimit.ts ipHash), never the address.
   Neon when DATABASE_URL is set (table platform_log), otherwise .data/platform_log.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";

export const LOG_EVENTS = [
  "sign-in", "sign-out", "lead-handled",
  // operator actions on teams and accounts (detail: { team } or { account }, and what changed)
  "team-created", "team-status", "team-note", "team-invite", "account-logout-all", "account-lock", "account-unlock",
  // Stripe's webhook (name "stripe"; detail: team, event type and id, the status it set)
  "stripe",
  // the operator resent AI meter events that had failed (billing.ts; detail: sent, failed)
  "ai-resend",
  // clubs (#60; detail: { club, ... }); name: the coach, the operator, or "verify" for the
  // club's own address. Requests to become club admin and their decisions, the operator's
  // verification mail and its use, admins added, removed or replaced, the club's official domain;
  // a club admin's licences, quantities and purchases
  "club-request", "club-decision", "club-verify-sent", "club-verified", "club-admin-added", "club-admin-removed", "club-admin-replaced", "club-domain",
  "club-licence", "club-quantity", "club-checkout",
] as const;
export type LogEvent = (typeof LOG_EVENTS)[number];
export type LogInput = { event: LogEvent; name: string | null; ipHash: string | null; detail?: Record<string, unknown> | null };
/** event: exactly; name: the entry's name or the account it is about (detail.account);
    from/to: ISO times, from inclusive, to exclusive. Empty = any. */
export type LogFilter = { event?: string | null; name?: string | null; from?: string | null; to?: string | null };
export type LogEntry = { id: string; at: string; event: string; name: string | null; ipHash: string | null; detail: Record<string, unknown> | null };

export interface PlatformLog {
  add(e: LogInput): Promise<void>;
  /** The newest `n`, newest first. */
  recent(n: number): Promise<LogEntry[]>;
  /** Newest first, `limit` from `offset`, of the entries that match. */
  query(f: LogFilter, limit: number, offset?: number): Promise<LogEntry[]>;
}

const FILE = join(process.cwd(), ".data", "platform_log.json");
const readAll = () => readJson<LogEntry[]>(FILE, []);

const fileStore: PlatformLog = {
  add(e) {
    return locked(FILE, async () => {
      const all = await readAll();
      const id = String(all.length ? Number(all[all.length - 1].id) + 1 : 1);
      all.push({ id, at: new Date().toISOString(), event: e.event, name: e.name, ipHash: e.ipHash, detail: e.detail ?? null });
      await writeJson(FILE, all);
    });
  },
  async recent(n) { return (await readAll()).slice(-n).reverse(); },
  async query(f, limit, offset = 0) {
    return (await readAll()).filter(e =>
      (!f.event || e.event === f.event)
      && (!f.name || e.name === f.name || e.detail?.account === f.name)
      && (!f.from || e.at >= new Date(f.from).toISOString())
      && (!f.to || e.at < new Date(f.to).toISOString()),
    ).reverse().slice(offset, offset + limit);
  },
};

type Row = { id: string; at: string | Date; event: string; name: string | null; ip_hash: string | null; detail: Record<string, unknown> | null };
const toEntry = (r: Row): LogEntry => ({ id: r.id, at: new Date(r.at).toISOString(), event: r.event, name: r.name, ipHash: r.ip_hash, detail: r.detail });

function neonStore(url: string): PlatformLog {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // a new table only: nothing existing changes
  const init = () => (ready ??= sql`
    CREATE TABLE IF NOT EXISTS platform_log (
      id bigserial PRIMARY KEY,
      at timestamptz NOT NULL DEFAULT now(),
      event text NOT NULL,
      name text,
      ip_hash text,
      detail jsonb
    )`.catch(e => { ready = null; throw e; }));
  return {
    async add(e) {
      await init();
      await sql`INSERT INTO platform_log (event, name, ip_hash, detail) VALUES (${e.event}, ${e.name}, ${e.ipHash}, ${e.detail ? JSON.stringify(e.detail) : null}::jsonb)`;
    },
    async recent(n) {
      await init();
      const rows = (await sql`SELECT id::text AS id, at, event, name, ip_hash, detail FROM platform_log ORDER BY id DESC LIMIT ${n}`) as Row[];
      return rows.map(toEntry);
    },
    async query(f, limit, offset = 0) {
      await init();
      const ev = f.event || null, name = f.name || null, from = f.from || null, to = f.to || null;
      const rows = (await sql`SELECT id::text AS id, at, event, name, ip_hash, detail FROM platform_log
        WHERE (${ev}::text IS NULL OR event = ${ev}::text)
          AND (${name}::text IS NULL OR name = ${name}::text OR detail->>'account' = ${name}::text)
          AND (${from}::timestamptz IS NULL OR at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR at < ${to}::timestamptz)
        ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}`) as Row[];
      return rows.map(toEntry);
    },
  };
}

let chosen: PlatformLog | null = null;
export const platformLog = () => (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);

/** Write an entry (null: nothing to write); a failing write is reported, never thrown, so
    what it records (a sign-in, an action) has happened and stands. `log` is for tests. */
export async function logSafely(e: LogInput | null, log: PlatformLog = platformLog()) {
  if (!e) return;
  try { await log.add(e); }
  catch (err) { console.error("platform_log: could not write", e.event, err); }
}
