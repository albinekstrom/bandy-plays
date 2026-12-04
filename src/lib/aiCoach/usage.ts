/* What the AI coach has been used for, per team: Neon when DATABASE_URL is set, otherwise
   .data/ai-usage.json (dev only).
   - ai_usage: one row per team and calendar month (Europe/Stockholm): delivered proposals
     (what "X of 30 included" counts and what is billed beyond that) and the tokens of every
     call that month, failed ones included.
   - ai_requests: one row per call to Claude (no prompt text): who, model, tokens, outcome,
     whether it was beyond the included ones and whether the coach used the proposal. For
     billing on the team's invoice later and for measuring quality.
   Tables are made on first use; additive only. */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson, writeJson, locked } from "../jsonfile";

/** The calendar month in Stockholm, "YYYY-MM": the month a proposal counts in. */
export function monthOf(d: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit" }).formatToParts(d);
  return `${parts.find(p => p.type === "year")!.value}-${parts.find(p => p.type === "month")!.value}`;
}

export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
export type Outcome = "ok" | "refused" | "tooLong" | "invalid" | "error";
export type Usage = { requests: number } & Tokens;
export interface AiRequest {
  id: string;
  team: string;
  account: string;
  mode: "new" | "next";
  model: string;
  tokens: Tokens;
  outcome: Outcome;
  /** Beyond the month's included proposals (billed). */
  extra: boolean;
}

export interface AiUsageStore {
  /** Count one more proposal in the month, atomically; the count after it. */
  reserve(team: string, month: string): Promise<number>;
  /** Take a counted proposal back (it was not delivered). */
  release(team: string, month: string): Promise<void>;
  addTokens(team: string, month: string, t: Tokens): Promise<void>;
  usage(team: string, month: string): Promise<Usage>;
  log(r: AiRequest): Promise<void>;
  /** The coach used the proposal. false when the team has no such request. */
  accept(team: string, id: string): Promise<boolean>;
  /** For tests and the eval: a team's logged requests, newest first. */
  requests(team: string): Promise<(AiRequest & { accepted: boolean; createdAt: string })[]>;
}

const ZERO: Usage = { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/* ---------- file store (dev) ---------- */
const FILE = join(process.cwd(), ".data", "ai-usage.json");
type FileData = { usage: Record<string, Usage>; requests: (AiRequest & { accepted: boolean; createdAt: string })[] };
const readAll = () => readJson<FileData>(FILE, { usage: {}, requests: [] });
const key = (team: string, month: string) => `${team}|${month}`;

const fileStore: AiUsageStore = {
  reserve(team, month) {
    return locked(FILE, async () => {
      const all = await readAll(), k = key(team, month);
      const u = { ...ZERO, ...all.usage[k] };
      u.requests += 1;
      all.usage[k] = u;
      await writeJson(FILE, all);
      return u.requests;
    });
  },
  release(team, month) {
    return locked(FILE, async () => {
      const all = await readAll(), u = all.usage[key(team, month)];
      if (!u) return;
      u.requests = Math.max(0, u.requests - 1);
      await writeJson(FILE, all);
    });
  },
  addTokens(team, month, t) {
    return locked(FILE, async () => {
      const all = await readAll(), k = key(team, month);
      const u = { ...ZERO, ...all.usage[k] };
      all.usage[k] = { requests: u.requests, input: u.input + t.input, output: u.output + t.output, cacheRead: u.cacheRead + t.cacheRead, cacheWrite: u.cacheWrite + t.cacheWrite };
      await writeJson(FILE, all);
    });
  },
  async usage(team, month) {
    return { ...ZERO, ...(await readAll()).usage[key(team, month)] };
  },
  log(r) {
    return locked(FILE, async () => {
      const all = await readAll();
      all.requests = [...all.requests, { ...r, accepted: false, createdAt: new Date().toISOString() }].slice(-1000);
      await writeJson(FILE, all);
    });
  },
  accept(team, id) {
    return locked(FILE, async () => {
      const all = await readAll();
      const r = all.requests.find(x => x.id === id && x.team === team);
      if (!r) return false;
      r.accepted = true;
      await writeJson(FILE, all);
      return true;
    });
  },
  async requests(team) {
    return (await readAll()).requests.filter(r => r.team === team).reverse();
  },
};

/* ---------- Neon ---------- */
function neonStore(url: string): AiUsageStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  const init = () => (ready ??= (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS ai_usage (
        team_id text NOT NULL,
        month text NOT NULL,
        requests integer NOT NULL DEFAULT 0,
        input_tokens bigint NOT NULL DEFAULT 0,
        output_tokens bigint NOT NULL DEFAULT 0,
        cache_read_tokens bigint NOT NULL DEFAULT 0,
        cache_write_tokens bigint NOT NULL DEFAULT 0,
        PRIMARY KEY (team_id, month)
      )`;
    await sql`
      CREATE TABLE IF NOT EXISTS ai_requests (
        id uuid PRIMARY KEY,
        team_id text NOT NULL,
        account text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        mode text NOT NULL,
        model text NOT NULL,
        input_tokens integer NOT NULL DEFAULT 0,
        output_tokens integer NOT NULL DEFAULT 0,
        cache_read_tokens integer NOT NULL DEFAULT 0,
        cache_write_tokens integer NOT NULL DEFAULT 0,
        outcome text NOT NULL,
        extra boolean NOT NULL DEFAULT false,
        accepted boolean NOT NULL DEFAULT false
      )`;
    await sql`CREATE INDEX IF NOT EXISTS ai_requests_team ON ai_requests (team_id, created_at)`;
  })().catch(e => { ready = null; throw e; }));

  return {
    async reserve(team, month) {
      await init();
      // one statement: concurrent proposals are counted one after the other (row lock)
      const rows = (await sql`
        INSERT INTO ai_usage AS u (team_id, month, requests) VALUES (${team}, ${month}, 1)
        ON CONFLICT (team_id, month) DO UPDATE SET requests = u.requests + 1
        RETURNING requests`) as { requests: number }[];
      return Number(rows[0].requests);
    },
    async release(team, month) {
      await init();
      await sql`UPDATE ai_usage SET requests = greatest(requests - 1, 0) WHERE team_id = ${team} AND month = ${month}`;
    },
    async addTokens(team, month, t) {
      await init();
      await sql`
        INSERT INTO ai_usage AS u (team_id, month, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
        VALUES (${team}, ${month}, ${t.input}, ${t.output}, ${t.cacheRead}, ${t.cacheWrite})
        ON CONFLICT (team_id, month) DO UPDATE SET
          input_tokens = u.input_tokens + ${t.input}, output_tokens = u.output_tokens + ${t.output},
          cache_read_tokens = u.cache_read_tokens + ${t.cacheRead}, cache_write_tokens = u.cache_write_tokens + ${t.cacheWrite}`;
    },
    async usage(team, month) {
      await init();
      const r = ((await sql`SELECT * FROM ai_usage WHERE team_id = ${team} AND month = ${month}`) as Record<string, unknown>[])[0];
      // bigint columns come back as strings
      return r ? { requests: Number(r.requests), input: Number(r.input_tokens), output: Number(r.output_tokens), cacheRead: Number(r.cache_read_tokens), cacheWrite: Number(r.cache_write_tokens) } : { ...ZERO };
    },
    async log(r) {
      await init();
      await sql`
        INSERT INTO ai_requests (id, team_id, account, mode, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, outcome, extra)
        VALUES (${r.id}, ${r.team}, ${r.account}, ${r.mode}, ${r.model}, ${r.tokens.input}, ${r.tokens.output}, ${r.tokens.cacheRead}, ${r.tokens.cacheWrite}, ${r.outcome}, ${r.extra})`;
    },
    async accept(team, id) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return false;
      await init();
      return ((await sql`UPDATE ai_requests SET accepted = true WHERE id = ${id} AND team_id = ${team} RETURNING id`) as unknown[]).length > 0;
    },
    async requests(team) {
      await init();
      const rows = (await sql`SELECT * FROM ai_requests WHERE team_id = ${team} ORDER BY created_at DESC, id`) as Record<string, unknown>[];
      return rows.map(r => ({
        id: String(r.id), team: String(r.team_id), account: String(r.account), mode: r.mode as "new" | "next", model: String(r.model),
        tokens: { input: Number(r.input_tokens), output: Number(r.output_tokens), cacheRead: Number(r.cache_read_tokens), cacheWrite: Number(r.cache_write_tokens) },
        outcome: r.outcome as Outcome, extra: !!r.extra, accepted: !!r.accepted, createdAt: new Date(r.created_at as string).toISOString(),
      }));
    },
  };
}

let chosen: AiUsageStore | null = null;
/** The usage store: Neon when DATABASE_URL is set, else the dev file. */
export function aiUsage(): AiUsageStore {
  if (!chosen) {
    const url = process.env.DATABASE_URL;
    if (url) chosen = neonStore(url);
    else if (process.env.VERCEL) throw new Error("DATABASE_URL is not set");
    else chosen = fileStore;
  }
  return chosen;
}
