/* Every call the AI coach makes to Claude, per team: table ai_requests (Neon when DATABASE_URL
   is set, otherwise .data/ai_requests.json, dev only). One row per call, never the prompt text:
   who, model, tokens, outcome, whether it was beyond Premium's quota and whether the coach used
   the proposal. For cost and quality. The month's count and its billing are billing.ts's (table
   ai_usage, reportAiUsage), not counted here. Made on first use; additive only. */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson, writeJson, locked } from "../jsonfile";

export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
export type Outcome = "ok" | "refused" | "tooLong" | "invalid" | "timeout" | "error";
export interface AiRequest {
  id: string;
  team: string;
  account: string;
  mode: "new" | "next";
  model: string;
  tokens: Tokens;
  outcome: Outcome;
  /** Beyond Premium's monthly quota (billed). */
  extra: boolean;
}

export interface AiRequestLog {
  log(r: AiRequest): Promise<void>;
  /** The coach used the proposal. false when the team has no such request. */
  accept(team: string, id: string): Promise<boolean>;
  /** For tests and the eval: a team's logged requests, newest first. */
  requests(team: string): Promise<(AiRequest & { accepted: boolean; createdAt: string })[]>;
}

/* ---------- file store (dev) ---------- */
const FILE = join(process.cwd(), ".data", "ai_requests.json");
type FileData = { requests: (AiRequest & { accepted: boolean; createdAt: string })[] };
const readAll = () => readJson<FileData>(FILE, { requests: [] });

const fileStore: AiRequestLog = {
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
function neonStore(url: string): AiRequestLog {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  const init = () => (ready ??= (async () => {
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

let chosen: AiRequestLog | null = null;
/** The request log: Neon when DATABASE_URL is set, else the dev file. */
export function aiRequests(): AiRequestLog {
  if (!chosen) {
    const url = process.env.DATABASE_URL;
    if (url) chosen = neonStore(url);
    else if (process.env.VERCEL) throw new Error("DATABASE_URL is not set");
    else chosen = fileStore;
  }
  return chosen;
}
