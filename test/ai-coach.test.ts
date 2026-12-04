import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";

/* The AI coach (src/lib/aiCoach): the draft -> play conversion and its checks, the gate (the
   team's plan), the month's count and billing (billing.ts) and the server side with a stand-in
   for the Claude client (no API calls, Stripe's stubbed). File stores, in a scratch directory. */
let draft: typeof import("../src/lib/aiCoach/draft");
let fixture: typeof import("../src/lib/aiCoach/fixture");
let access: typeof import("../src/lib/aiCoach/access");
let usage: typeof import("../src/lib/aiCoach/usage");
let handler: typeof import("../src/lib/aiCoach/handler");
let billing: typeof import("../src/lib/billing");
let plans: typeof import("../src/lib/plans");
let prompt: typeof import("../src/lib/aiCoach/prompt");
let play: typeof import("../src/lib/play");
let schema: typeof import("../src/lib/schema");
let bandy: import("../src/lib/sports").Sport;

before(async () => {
  delete process.env.DATABASE_URL;
  process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-ai-")));
  draft = await import("../src/lib/aiCoach/draft");
  fixture = await import("../src/lib/aiCoach/fixture");
  access = await import("../src/lib/aiCoach/access");
  usage = await import("../src/lib/aiCoach/usage");
  handler = await import("../src/lib/aiCoach/handler");
  billing = await import("../src/lib/billing");
  plans = await import("../src/lib/plans");
  // "first": Fri premium (unlimited AI) for the tests that aren't about the plan
  await plans.plans().set("first", { status: "gift", ends: null }, "olof", "gift");
  prompt = await import("../src/lib/aiCoach/prompt");
  play = await import("../src/lib/play");
  schema = await import("../src/lib/schema");
  ({ bandy } = await import("../src/lib/sports"));
});

beforeEach(() => {
  for (const k of ["AI_COACH_TEAMS", "AI_QUOTA_INCLUDED", "AI_DAILY_CEILING", "PRICE_AI_OVERAGE_SEK", "AI_MODEL", "AI_EFFORT", "STRIPE_SECRET_KEY", "STRIPE_PRICE_ID"]) delete process.env[k];
});

let at = 0;
/** A team on Stripe's Premium (or Obegränsad), as the webhook stores it. */
const stripeTeam = (team: string, tier: "premium" | "premium_unlimited" = "premium") =>
  plans.plans().applyStripe(team, { plan: { status: "premium", ends: null }, tier, customer: "cus_" + team, subscription: "sub_" + team, eventAt: ++at, eventId: `evt_ai_${at}`, reason: "test" });

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/* ---------- draft -> play ---------- */

test("a valid draft becomes a play that passes parsePlayData and the motion rules", () => {
  const r = draft.draftToNewPlay(fixture.NEW_PLAY_DRAFT, bandy);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.problems));
  const d = r.value;
  assert.equal(d.sport, "bandy");
  assert.equal(d.pieces.length, 22);
  assert.equal(d.steps.length, fixture.NEW_PLAY_DRAFT.steps.length + 1); // + where it ends
  assert.ok(schema.parsePlayData(d));
  assert.deepEqual(draft.checkMotion(d.pieces, d.steps, bandy), []);
  const label = (id: string | null) => d.pieces.find(p => p.id === id)?.label;
  // the ball goes VB -> VH -> VT -> HT, and HT keeps it for the shot
  assert.deepEqual(d.steps.map(s => label(s.ball.holder)), ["VB", "VH", "VT", "HT", "HT"]);
  assert.equal(d.steps[0].text, fixture.NEW_PLAY_DRAFT.steps[0].text);
  // the ball holder's run is a dribble, a pass goes straight to where the receiver ends
  const s1 = d.steps[1], vh = d.pieces.find(p => p.label === "VH")!.id;
  assert.equal(s1.arrows.find(a => a.piece === vh)?.kind, "drib");
  const pass = s1.arrows.find(a => a.kind === "pass")!;
  const vt = d.pieces.find(p => p.label === "VT")!.id;
  assert.deepEqual(pass.pts[1], [d.steps[2].pos[vt].x, d.steps[2].pos[vt].y]);
});

test("next steps continue from the play's last step, built with stepAfter", () => {
  const d = play.newPlayData(bandy);
  const r = draft.draftToNextSteps(d.pieces, d.steps, fixture.NEXT_STEPS_DRAFT, bandy);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.problems));
  assert.equal(r.value.base, 0);
  assert.equal(r.value.steps[0].id, d.steps[0].id); // the last step gets the first moves
  assert.equal(r.value.steps.length, 3);
  const all = [...r.value.steps];
  assert.deepEqual(draft.checkMotion(d.pieces, all, bandy), []);
  // a last step that already has moves gets a new step after it first
  const moved = { ...d.steps[0], arrows: [{ id: "a", kind: "run" as const, piece: d.pieces[2].id, pts: [[14, 18], [20, 20]] as [number, number][] }] };
  const r2 = draft.draftToNextSteps(d.pieces, [moved], fixture.NEXT_STEPS_DRAFT, bandy);
  assert.ok(r2.ok);
  assert.equal(r2.value.steps[0], moved);
  assert.equal(r2.value.steps.length, 4);
  assert.deepEqual(draft.checkMotion(d.pieces, r2.value.steps, bandy), []);
  // pieces may not be given for next steps
  const bad = draft.draftToNextSteps(d.pieces, d.steps, { ...fixture.NEXT_STEPS_DRAFT, pieces: fixture.NEW_PLAY_DRAFT.pieces }, bandy);
  assert.deepEqual(!bad.ok && bad.problems, ["piecesGiven"]);
});

test("a point far outside the rink is refused, one just outside is moved in", () => {
  const far = clone(fixture.NEW_PLAY_DRAFT);
  far.steps[0].runs[1].path = [{ x: 70, y: -20 }];
  const r = draft.draftToNewPlay(far, bandy);
  assert.ok(!r.ok && r.problems.includes("outside"));
  const farPiece = clone(fixture.NEW_PLAY_DRAFT);
  farPiece.pieces[0].x = bandy.length + 40;
  assert.ok(!draft.draftToNewPlay(farPiece, bandy).ok);

  const near = clone(fixture.NEW_PLAY_DRAFT);
  near.steps[0].runs[1].path = [{ x: 70, y: -1 }];
  const ok = draft.draftToNewPlay(near, bandy);
  assert.ok(ok.ok);
  assert.ok(ok.repairs >= 1);
  for (const s of ok.value.steps) for (const p of Object.values(s.pos)) assert.ok(p.y >= 0 && p.y <= bandy.width);
});

test("the rink's size comes from the sport", () => {
  const small = { ...bandy, length: 60, width: 40 };
  const r = draft.draftToNewPlay(fixture.NEW_PLAY_DRAFT, small);
  assert.ok(!r.ok && r.problems.includes("outside")); // opponents at x = 103.5 are far off a 60 m rink
});

test("unknown or repeated position codes, and a ball not with our player, are refused", () => {
  const unknown = clone(fixture.NEW_PLAY_DRAFT);
  unknown.pieces[3] = { ...unknown.pieces[3], code: "XX" };
  assert.deepEqual((r => !r.ok && r.problems)(draft.draftToNewPlay(unknown, bandy)), ["unknownCode"]);
  const twice = clone(fixture.NEW_PLAY_DRAFT);
  twice.pieces[3] = { ...twice.pieces[3], ref: "HB2", code: "VB" };
  assert.ok((r => !r.ok && r.problems.includes("duplicateCode"))(draft.draftToNewPlay(twice, bandy)));
  const theirBall = clone(fixture.NEW_PLAY_DRAFT);
  theirBall.ball = "T5";
  assert.ok((r => !r.ok && r.problems.includes("noBall"))(draft.draftToNewPlay(theirBall, bandy)));
});

test("the ball can't teleport: passes only from its holder, to a teammate", () => {
  const notHolder = clone(fixture.NEW_PLAY_DRAFT);
  notHolder.steps[1].pass = { from: "MM", to: "VT", lob: false }; // VH has it
  assert.ok((r => !r.ok && r.problems.includes("passNotHolder"))(draft.draftToNewPlay(notHolder, bandy)));
  const toThem = clone(fixture.NEW_PLAY_DRAFT);
  toThem.steps[0].pass = { from: "VB", to: "T7", lob: false };
  assert.ok((r => !r.ok && r.problems.includes("passToOpponent"))(draft.draftToNewPlay(toThem, bandy)));
  const ghost = clone(fixture.NEW_PLAY_DRAFT);
  ghost.steps[0].runs.push({ ref: "XX", path: [{ x: 50, y: 50 }] });
  assert.ok((r => !r.ok && r.problems.includes("unknownRef"))(draft.draftToNewPlay(ghost, bandy)));
});

test("checkMotion finds a player who moves without a run, and a ball that changes hands without a pass", () => {
  const r = draft.draftToNewPlay(fixture.NEW_PLAY_DRAFT, bandy);
  assert.ok(r.ok);
  const steps = clone(r.value.steps);
  const mv = r.value.pieces.find(p => p.label === "MV")!.id;
  steps[2].pos[mv] = { ...steps[2].pos[mv], x: 40 }; // the keeper jumps 38 m
  assert.deepEqual(draft.checkMotion(r.value.pieces, steps, bandy), ["teleport"]);
  const ball = clone(r.value.steps);
  ball[4].ball = { ...ball[3].ball, holder: mv }; // no pass in step 4, yet the keeper has it
  assert.ok(draft.checkMotion(r.value.pieces, ball, bandy).includes("ballJump"));
  // only from `from` on: an old step's oddity doesn't stop new steps
  assert.deepEqual(draft.checkMotion(r.value.pieces, steps, bandy, 3), []);
});

test("parseDraft refuses a wrong shape", () => {
  assert.equal(draft.parseDraft(null), null);
  assert.equal(draft.parseDraft({ ...fixture.NEW_PLAY_DRAFT, steps: [] }), null);
  assert.equal(draft.parseDraft({ ...fixture.NEW_PLAY_DRAFT, steps: Array(9).fill(fixture.NEW_PLAY_DRAFT.steps[0]) }), null);
  assert.equal(draft.parseDraft({ ...fixture.NEW_PLAY_DRAFT, ball: 3 }), null);
  assert.ok(draft.parseDraft(clone(fixture.NEW_PLAY_DRAFT)));
});

/* ---------- the prompt ---------- */

test("the system prompt is frozen: the same bytes every time, no date, sizes from the sport", () => {
  const a = prompt.systemPrompt(bandy), b = prompt.systemPrompt(bandy);
  assert.equal(a, b);
  assert.ok(!/20\d\d-\d\d/.test(a));
  assert.ok(a.includes("105 m long") && a.includes("65 m wide"));
  for (const p of bandy.positions) assert.ok(a.includes(p.code + " = "));
  // the coach's text only in the user message
  const u = prompt.newPlayMessage("kontring vänster", "sv");
  assert.ok(u.includes("kontring vänster") && u.includes("Swedish"));
  const d = play.newPlayData(bandy);
  const n = prompt.nextStepsMessage("passa ut", "en", d.pieces, d.steps, "Uppspel");
  assert.ok(n.includes("MV us (1.5, 32.5)") && n.includes("Ball: with MV") && n.includes("English"));
});

/* ---------- the gate ---------- */

test("aiTier: the team's plan; Obegränsad and Fri premium unlimited, Premium and a trial premium, Gratis none", async () => {
  assert.equal(await access.aiTier("first"), "unlimited"); // Fri premium
  await stripeTeam("tu", "premium_unlimited");
  assert.equal(await access.aiTier("tu"), "unlimited");
  await stripeTeam("tpp");
  assert.equal(await access.aiTier("tpp"), "premium");
  await plans.plans().set("ttr", { status: "trial", ends: "2099-01-01" }, "olof", "trial");
  assert.equal(await access.aiTier("ttr"), "premium");
  await plans.plans().set("tend", { status: "trial", ends: "2020-01-01" }, "olof", "trial");
  assert.equal(await access.aiTier("tend"), null); // the trial is over
  assert.equal(await access.aiTier("t2"), null); // Gratis
  assert.equal(await access.aiTier(""), null);
  assert.equal(access.dailyCeiling(), 60);
  // local dev only: AI_COACH_TEAMS gives a team the AI coach whatever its plan
  process.env.AI_COACH_TEAMS = " t2 , t3";
  assert.equal(await access.aiTier("t3"), "unlimited");
  const env = process.env as Record<string, string | undefined>, node = env.NODE_ENV;
  env.NODE_ENV = "production";
  try { assert.equal(await access.aiTier("t3"), null); } finally { env.NODE_ENV = node; }
});

/* ---------- the server side ---------- */

type Me = { name: string; role: "admin" | "player" | "team" | "operator"; team: string };
const trainer = (team = "first", name = "erik"): Me => ({ name, role: "admin", team });
const deps = (over: Partial<import("../src/lib/aiCoach/handler").Deps> = {}) =>
  ({ client: fixture.fakeClient(), locale: "sv" as const, canSee: async () => true, ...over });
const ask = (text = "kontring via vänsterkanten, tre passningar") => ({ mode: "new", text });

test("refused without login, for the team account and players, for teams without the AI coach, and when not set up", async () => {
  assert.equal((await handler.suggest(null, ask(), deps())).status, 401);
  assert.equal((await handler.suggest({ name: "laget", role: "team", team: "first" }, ask(), deps())).status, 403);
  assert.equal((await handler.suggest({ name: "pelle", role: "player", team: "first" }, ask(), deps())).status, 403);
  const other = await handler.suggest(trainer("t9"), ask(), deps());
  assert.deepEqual([other.status, other.body.error], [403, "notAllowed"]);
  const off = await handler.suggest(trainer("first", "anna"), ask(), deps({ client: null }));
  assert.deepEqual([off.status, off.body.error], [503, "notSetUp"]);
  assert.equal((await handler.status(trainer(), { client: null })).body.configured, false);
  assert.equal((await handler.status({ name: "laget", role: "team", team: "first" }, { client: null })).status, 403);
  assert.equal((await handler.suggest(trainer("first", "anna"), { mode: "new", text: "x" }, deps())).status, 400);
});

test("a proposal: the call as the docs say, a play that can be saved, usage logged without the text", async () => {
  let seen: Record<string, unknown> | null = null;
  const base = fixture.fakeClient();
  const client = { beta: { messages: { stream(p: never, o: never) { seen = p; return base.beta.messages.stream(p, o); } } } };
  const r = await handler.suggest(trainer("first", "bo"), ask(), deps({ client }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.name, "Kontring via vänsterkanten");
  assert.ok(schema.parsePlayData(r.body.data));
  const p = seen as unknown as { model: string; betas: string[]; fallbacks: string; thinking?: unknown; output_config: { effort: string; format: { type: string } }; system: { cache_control?: unknown }[]; messages: { content: string }[] };
  assert.equal(p.model, "claude-sonnet-5-5");
  assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(p.fallbacks, "default");
  assert.equal(p.thinking, undefined);
  assert.equal(p.output_config.effort, "medium");
  assert.equal(p.output_config.format.type, "json_schema");
  assert.deepEqual(p.system[0].cache_control, { type: "ephemeral" });
  assert.ok(p.messages[0].content.includes("kontring via vänsterkanten"));
  const log = (await usage.aiRequests().requests("first")).find(x => x.id === r.body.id)!;
  assert.equal(log.outcome, "ok");
  assert.equal(log.account, "bo");
  assert.equal(log.tokens.output, 1800);
  assert.ok(!JSON.stringify(log).includes("vänsterkanten"));
  assert.equal((await handler.accepted(trainer("first", "bo"), r.body.id)).status, 200);
  assert.equal((await usage.aiRequests().requests("first")).find(x => x.id === r.body.id)!.accepted, true);
  assert.equal((await handler.accepted(trainer("t9"), r.body.id)).status, 404); // another team's
  assert.equal((await handler.accepted({ name: "laget", role: "team", team: "first" }, r.body.id)).status, 403);
});

test("next steps need a play the trainer may see, and come back as the line from its last step", async () => {
  const d = play.newPlayData(bandy);
  const body = { mode: "next", text: "rulla ut till VB", playId: "p1", name: "Uppspel", pieces: d.pieces, steps: d.steps, sport: "bandy" };
  assert.equal((await handler.suggest(trainer("first", "cia"), body, deps({ canSee: async () => false }))).status, 404);
  assert.equal((await handler.suggest(trainer("first", "cia"), { ...body, steps: [] }, deps())).status, 400);
  const r = await handler.suggest(trainer("first", "cia"), body, deps());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.base, 0);
  assert.equal((r.body.steps as unknown[]).length, 3);
});

test("a refused, cut off or broken answer is reported, not counted, and nothing else happens", async () => {
  await stripeTeam("tr");
  const msg = (stop: string, text: string) => ({ beta: { messages: { stream: () => ({ finalMessage: async () => ({ model: "m", stop_reason: stop, content: [{ type: "text", text }], usage: { input_tokens: 5, output_tokens: 7 } }) }) } } });
  for (const [stop, text, err] of [["refusal", "", "refused"], ["max_tokens", "{\"ti", "tooLong"], ["end_turn", "{}", "invalid"], ["end_turn", "nope", "invalid"]]) {
    const r = await handler.suggest(trainer("tr", "dan"), ask(), deps({ client: msg(stop, text) as never }));
    assert.deepEqual([r.status, r.body.error], [422, err]);
  }
  const bad = clone(fixture.NEW_PLAY_DRAFT);
  bad.ball = "nobody";
  const r = await handler.suggest(trainer("tr", "dan"), ask(), deps({ client: fixture.fakeClient(() => bad) }));
  assert.deepEqual([r.status, r.body.error], [422, "invalid"]);
  const thrown = { beta: { messages: { stream: () => ({ finalMessage: async () => { throw new Error("boom"); } }) } } };
  assert.equal((await handler.suggest(trainer("tr", "dan"), ask(), deps({ client: thrown }))).status, 502);
  assert.equal(await billing.aiUsage("tr"), 0); // nothing delivered, nothing counted
  const logged = await usage.aiRequests().requests("tr");
  assert.deepEqual(logged.map(x => x.outcome), ["error", "invalid", "invalid", "invalid", "tooLong", "refused"]);
  assert.equal(logged.reduce((n, x) => n + x.tokens.output, 0), 7 * 4 + 1800); // but every call's tokens are kept
});

test("paid Premium: past the included proposals only after the coach's yes, each one billed once at its price", async () => {
  await stripeTeam("tp");
  process.env.AI_QUOTA_INCLUDED = "2";
  process.env.PRICE_AI_OVERAGE_SEK = "3";
  process.env.STRIPE_SECRET_KEY = "sk_test_k";
  process.env.STRIPE_PRICE_ID = "price_p";
  const sent: Record<string, string>[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    assert.equal(String(url), "https://api.stripe.com/v1/billing/meter_events");
    sent.push(Object.fromEntries(new URLSearchParams(String(init?.body))));
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const me = trainer("tp", "eva");
    for (let i = 0; i < 2; i++) assert.equal((await handler.suggest(me, ask(), deps())).status, 200);
    const st = await handler.status(me, { client: fixture.fakeClient() });
    assert.deepEqual([st.body.tier, st.body.used, st.body.included, st.body.priceSek, st.body.month], ["premium", 2, 2, 3, billing.usagePeriod()]);
    assert.equal(sent.length, 0); // the included ones
    const no = await handler.suggest(me, ask(), deps());
    assert.deepEqual([no.status, no.body.error, no.body.priceSek], [402, "confirmExtra", 3]);
    assert.equal(await billing.aiUsage("tp"), 2); // asking isn't counted
    const yes = await handler.suggest(me, { ...ask(), confirmExtra: true }, deps());
    assert.equal(yes.status, 200);
    assert.equal(yes.body.used, 3);
    assert.deepEqual(sent.map(x => [x.identifier, x["payload[value]"]]), [[`ai:tp:${billing.usagePeriod()}:p3`, "1"]]);
    const logged = await usage.aiRequests().requests("tp");
    assert.deepEqual(logged.map(x => x.extra), [true, false, false]);
  } finally { globalThis.fetch = realFetch; }
});

test("a trial (or Premium without a Stripe customer) has the month's quota and then stops: 403, never a 402", async () => {
  process.env.AI_QUOTA_INCLUDED = "1";
  await plans.plans().set("tt", { status: "trial", ends: "2099-01-01" }, "olof", "trial");
  const me = trainer("tt", "fia");
  const tr = await handler.suggest(me, ask(), deps());
  assert.equal(tr.status, 200);
  assert.deepEqual([tr.body.tier, tr.body.used, tr.body.included, tr.body.billed, tr.body.priceSek], ["premium", 1, 1, false, undefined]);
  for (const body of [ask(), { ...ask(), confirmExtra: true }]) { // a yes changes nothing: it can't be billed
    const no = await handler.suggest(me, body, deps());
    assert.deepEqual([no.status, no.body.error], [403, "quotaUsed"]);
  }
  assert.equal(await billing.aiUsage("tt"), 1); // ai_usage.used
  assert.equal((await usage.aiRequests().requests("tt")).length, 1); // no call made
  // unlimited: never asks, no count, counted all the same; Gratis: nothing
  await stripeTeam("tun", "premium_unlimited");
  const un = await handler.suggest(trainer("tun", "gus"), ask(), deps());
  assert.deepEqual([un.status, un.body.tier, un.body.used], [200, "unlimited", undefined]);
  assert.equal(await billing.aiUsage("tun"), 1);
  const free = await handler.status(trainer("tfree"), { client: fixture.fakeClient() });
  assert.deepEqual([free.status, free.body.error], [403, "notAllowed"]);
});

test("a 402 or a used-up quota uses no fair use", async () => {
  await stripeTeam("tq");
  process.env.AI_QUOTA_INCLUDED = "0";
  process.env.AI_DAILY_CEILING = "1";
  const me = trainer("tq", "ola");
  for (let i = 0; i < handler.USER_LIMIT + 3; i++) assert.equal((await handler.suggest(me, ask(), deps())).status, 402);
  assert.equal((await handler.suggest(me, { ...ask(), confirmExtra: true }, deps())).status, 200);
});

test("past the quota without the coach's yes (another proposal landed meanwhile): delivered, never billed", async () => {
  await stripeTeam("trc");
  process.env.AI_QUOTA_INCLUDED = "1";
  process.env.STRIPE_SECRET_KEY = "sk_test_k";
  process.env.STRIPE_PRICE_ID = "price_p";
  const sent: string[] = [];
  const realFetch = globalThis.fetch, warn = console.warn;
  globalThis.fetch = (async (_u: string | URL, init?: RequestInit) => { sent.push(String(init?.body)); return new Response("{}", { status: 200 }); }) as typeof fetch;
  console.warn = () => {};
  try {
    const base = fixture.fakeClient();
    // the quota's last proposal is taken by another trainer while this one is being drawn
    const racing = { beta: { messages: { stream(p: never, o: never) {
      const s = base.beta.messages.stream(p, o);
      return { finalMessage: async () => { await billing.reportAiUsage("trc", 1, undefined, { confirmed: true }); return s.finalMessage(); } };
    } } } };
    const r = await handler.suggest(trainer("trc", "per"), ask(), deps({ client: racing }));
    assert.equal(r.status, 200);
    assert.equal(await billing.aiUsage("trc"), 2);
    assert.deepEqual(sent, []); // the one past the quota had no yes
  } finally { globalThis.fetch = realFetch; console.warn = warn; }
});

test("a call that runs out of time is aborted: 504, logged as timeout, never counted or billed", async () => {
  await stripeTeam("tto");
  let opts: { signal?: AbortSignal; maxRetries?: number } = {};
  const slow = { beta: { messages: { stream(_p: never, o: typeof opts) {
    opts = o;
    return { finalMessage: () => new Promise<never>((_, reject) => o.signal!.addEventListener("abort", () => reject(new Error("aborted")))) };
  } } } };
  const errors = console.error;
  console.error = () => {};
  try {
    const r = await handler.suggest(trainer("tto", "siv"), ask(), deps({ client: slow as never, timeoutMs: 30 }));
    assert.deepEqual([r.status, r.body.error], [504, "timeout"]);
  } finally { console.error = errors; }
  assert.ok(opts.signal instanceof AbortSignal);
  assert.equal(opts.maxRetries, 0);
  assert.deepEqual((await usage.aiRequests().requests("tto")).map(x => x.outcome), ["timeout"]);
  assert.equal(await billing.aiUsage("tto"), 0);
});

test("Anthropic's errors: busy and overloaded 503 busy, a bad key or model 503 notConfigured", async () => {
  const errors = console.error;
  console.error = () => {};
  try {
    for (const [status, expect] of [[429, "busy"], [529, "busy"], [401, "notConfigured"], [404, "notConfigured"], [400, "notConfigured"], [500, "failed"]] as const) {
      const failing = { beta: { messages: { stream: () => ({ finalMessage: async () => { throw Anthropic.APIError.generate(status, { error: { message: "x" } }, "x", new Headers()); } }) } } };
      const r = await handler.suggest(trainer("first", `err${status}`), ask(), deps({ client: failing }));
      assert.deepEqual([r.status, r.body.error], [expect === "failed" ? 502 : 503, expect], String(status));
    }
  } finally { console.error = errors; }
});

test("the open play's own text is capped in the prompt: the last 8 step texts, 140 characters each, the name", () => {
  const d = play.newPlayData(bandy);
  const steps = Array.from({ length: 12 }, (_, i) => ({ ...d.steps[0], id: `s${i}`, text: `steg${i + 1} ` + "x".repeat(300) }));
  const m = prompt.nextStepsMessage("vidare", "sv", d.pieces, steps, "<b>" + "N".repeat(200));
  assert.ok(!m.includes("steg4 ") && m.includes("5. steg5 ") && m.includes("12. steg12 "));
  for (const line of m.split("\n").filter(l => /^\d+\. steg/.test(l))) assert.ok(line.length <= 4 + 140, line);
  assert.ok(m.includes("<name>b" + "N".repeat(79) + "</name>"));
});

test("fair use: per user in 10 minutes, per team in a day", async () => {
  process.env.AI_COACH_TEAMS = "tf,tg";
  for (let i = 0; i < handler.USER_LIMIT; i++) assert.equal((await handler.suggest(trainer("tf", "gun"), ask(), deps())).status, 200);
  const r = await handler.suggest(trainer("tf", "gun"), ask(), deps());
  assert.deepEqual([r.status, r.body.error], [429, "rateLimited"]);
  assert.equal((await handler.suggest(trainer("tf", "hans"), ask(), deps())).status, 200); // another trainer
  process.env.AI_DAILY_CEILING = "2";
  assert.equal((await handler.suggest(trainer("tg", "ida"), ask(), deps())).status, 200);
  assert.equal((await handler.suggest(trainer("tg", "jan"), ask(), deps())).status, 200);
  const c = await handler.suggest(trainer("tg", "kim"), ask(), deps());
  assert.deepEqual([c.status, c.body.error], [429, "dailyCeiling"]);
});
