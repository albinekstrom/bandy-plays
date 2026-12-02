/* The /platform audit log: every sign-in attempt (ok or not, and why), sign-out and action.
   Append-only: nothing here updates or deletes. IPs only as the rate limiter's keyed hash
   (ratelimit.ts ipHash), never the address.
   Neon when DATABASE_URL is set (table platform_log), otherwise .data/platform_log.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";

export type LogEvent = "sign-in" | "sign-out" | "lead-handled";
export type LogInput = { event: LogEvent; name: string | null; ipHash: string | null; detail?: Record<string, unknown> | null };
export type LogEntry = { id: string; at: string; event: string; name: string | null; ipHash: string | null; detail: Record<string, unknown> | null };

interface PlatformLog {
  add(e: LogInput): Promise<void>;
  /** The newest `n`, newest first. */
  recent(n: number): Promise<LogEntry[]>;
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
};

type Row = { id: string; at: string | Date; event: string; name: string | null; ip_hash: string | null; detail: Record<string, unknown> | null };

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
      return rows.map(r => ({ id: r.id, at: new Date(r.at).toISOString(), event: r.event, name: r.name, ipHash: r.ip_hash, detail: r.detail }));
    },
  };
}

let chosen: PlatformLog | null = null;
export const platformLog = () => (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
