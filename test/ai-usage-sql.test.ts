import { test, before } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";

/* The AI coach's tables (ai_usage, ai_requests) against real SQL: @neondatabase/serverless
   swapped for PGlite (test/support/neon-pglite.mjs), as in neon-sql.test.ts. */
const SHIM = new URL("./support/neon-pglite.mjs", import.meta.url).href;
type Resolve = (spec: string, ctx: unknown, next: (spec: string, ctx: unknown) => unknown) => unknown;
const { registerHooks } = nodeModule as unknown as { registerHooks(h: { resolve: Resolve }): void };
registerHooks({
  resolve: (spec, ctx, next) => spec === "@neondatabase/serverless" ? { url: SHIM, shortCircuit: true } : next(spec, ctx),
});
process.env.DATABASE_URL = "postgres://pglite/test"; // never contacted: the shim answers

type Pg = { query(s: string, p?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
let pg: Pg;
let usage: typeof import("../src/lib/aiCoach/usage");

before(async () => {
  ({ pg } = (await import(SHIM)) as { pg: Pg });
  usage = await import("../src/lib/aiCoach/usage");
});

const tokens = { input: 100, output: 2000, cacheRead: 3000, cacheWrite: 50 };

test("ai_usage: counted per team and month, atomically, given back, tokens added; a new month starts over", async () => {
  const s = usage.aiUsage();
  const counts = await Promise.all(Array.from({ length: 5 }, () => s.reserve("a", "2026-12")));
  assert.deepEqual(counts.sort(), [1, 2, 3, 4, 5]);
  await s.release("a", "2026-12");
  assert.equal(await s.reserve("a", "2027-01"), 1);
  assert.equal(await s.reserve("b", "2026-12"), 1); // another team
  await s.addTokens("a", "2026-12", tokens);
  await s.addTokens("a", "2026-12", tokens);
  await s.addTokens("c", "2026-12", tokens); // tokens without a delivered proposal
  assert.deepEqual(await s.usage("a", "2026-12"), { requests: 4, input: 200, output: 4000, cacheRead: 6000, cacheWrite: 100 });
  assert.deepEqual(await s.usage("c", "2026-12"), { requests: 0, ...tokens });
  assert.equal((await s.usage("a", "2027-02")).requests, 0);
  await s.release("none", "2026-12"); // no row: nothing happens
  const cols = (await pg.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'ai_usage' ORDER BY column_name")).rows.map(r => r.column_name);
  assert.deepEqual(cols, ["cache_read_tokens", "cache_write_tokens", "input_tokens", "month", "output_tokens", "requests", "team_id"]);
});

test("ai_requests: one row per call, no prompt text, accepted only within the team", async () => {
  const s = usage.aiUsage();
  const id = crypto.randomUUID();
  await s.log({ id, team: "a", account: "erik", mode: "new", model: "claude-sonnet-5-5", tokens, outcome: "ok", extra: true });
  await s.log({ id: crypto.randomUUID(), team: "a", account: "erik", mode: "next", model: "claude-sonnet-5-5", tokens, outcome: "invalid", extra: false });
  assert.equal(await s.accept("b", id), false);
  assert.equal(await s.accept("a", "not-a-uuid"), false);
  assert.equal(await s.accept("a", id), true);
  const rows = await s.requests("a");
  assert.equal(rows.length, 2);
  const r = rows.find(x => x.id === id)!;
  assert.deepEqual([r.accepted, r.extra, r.outcome, r.tokens.output], [true, true, "ok", 2000]);
  const cols = (await pg.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'ai_requests'")).rows.map(r => r.column_name);
  assert.ok(!cols.some(c => /text|prompt|description/.test(String(c))));
});
