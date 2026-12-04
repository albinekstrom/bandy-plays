import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* The AI coach (src/lib/aiCoach): the draft -> play conversion and its checks, the gate, the
   month's count and the server side with a stand-in for the Claude client (no API calls).
   File stores, in a scratch directory. */
let draft: typeof import("../src/lib/aiCoach/draft");
let fixture: typeof import("../src/lib/aiCoach/fixture");
let access: typeof import("../src/lib/aiCoach/access");
let usage: typeof import("../src/lib/aiCoach/usage");
let handler: typeof import("../src/lib/aiCoach/handler");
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
  prompt = await import("../src/lib/aiCoach/prompt");
  play = await import("../src/lib/play");
  schema = await import("../src/lib/schema");
  ({ bandy } = await import("../src/lib/sports"));
});

beforeEach(() => {
  for (const k of ["AI_COACH_TEAMS", "AI_COACH_PREMIUM_TEAMS", "AI_QUOTA_INCLUDED", "AI_DAILY_CEILING", "AI_OVERAGE_SEK", "AI_MODEL", "AI_EFFORT"]) delete process.env[k];
});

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

test("aiTier / aiAllowed: the first team and AI_COACH_TEAMS unlimited, AI_COACH_PREMIUM_TEAMS premium, others none", async () => {
  assert.equal(await access.aiTier("first"), "unlimited");
  assert.equal(await access.aiAllowed("first"), true);
  assert.equal(await access.aiAllowed("t2"), false);
  assert.equal(await access.aiAllowed(""), false);
  process.env.AI_COACH_TEAMS = " t2 , t3";
  process.env.AI_COACH_PREMIUM_TEAMS = "t4";
  assert.equal(await access.aiTier("t3"), "unlimited");
  assert.equal(await access.aiTier("t4"), "premium");
  assert.equal(await access.aiTier("t5"), null);
  assert.equal(access.includedPerMonth(), 30);
  assert.equal(access.overageSek(), 2);
  assert.equal(access.dailyCeiling(), 60);
  process.env.AI_QUOTA_INCLUDED = "nonsense";
  assert.equal(access.includedPerMonth(), 30);
});

/* ---------- the month's count ---------- */

test("the month is Stockholm's: a proposal late on New Year's Eve (UTC) counts in January", async () => {
  assert.equal(usage.monthOf(new Date("2026-12-31T22:59:00Z")), "2026-12");
  assert.equal(usage.monthOf(new Date("2026-12-31T23:30:00Z")), "2027-01"); // 00:30 in Stockholm
  assert.equal(usage.monthOf(new Date("2026-06-30T22:30:00Z")), "2026-07"); // summer time
  const s = usage.aiUsage();
  assert.equal(await s.reserve("rollover", "2026-12"), 1);
  assert.equal(await s.reserve("rollover", "2026-12"), 2);
  assert.equal(await s.reserve("rollover", "2027-01"), 1); // a new month starts over
  await s.release("rollover", "2026-12");
  await s.addTokens("rollover", "2026-12", { input: 10, output: 20, cacheRead: 30, cacheWrite: 5 });
  assert.deepEqual(await s.usage("rollover", "2026-12"), { requests: 1, input: 10, output: 20, cacheRead: 30, cacheWrite: 5 });
  assert.deepEqual(await s.usage("rollover", "2027-02"), { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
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
  const log = (await usage.aiUsage().requests("first")).find(x => x.id === r.body.id)!;
  assert.equal(log.outcome, "ok");
  assert.equal(log.account, "bo");
  assert.equal(log.tokens.output, 1800);
  assert.ok(!JSON.stringify(log).includes("vänsterkanten"));
  assert.equal((await handler.accepted(trainer("first", "bo"), r.body.id)).status, 200);
  assert.equal((await usage.aiUsage().requests("first")).find(x => x.id === r.body.id)!.accepted, true);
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
  const s = usage.aiUsage(), month = usage.monthOf();
  process.env.AI_COACH_PREMIUM_TEAMS = "tr";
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
  const u = await s.usage("tr", month);
  assert.equal(u.requests, 0); // nothing delivered
  assert.equal(u.output, 7 * 4 + 1800); // but every call's tokens are kept
  assert.deepEqual((await s.requests("tr")).map(x => x.outcome), ["error", "invalid", "invalid", "invalid", "tooLong", "refused"]);
});

test("premium: past the included proposals only after the coach's yes, each one reported once", async () => {
  process.env.AI_COACH_PREMIUM_TEAMS = "tp";
  process.env.AI_QUOTA_INCLUDED = "2";
  process.env.AI_OVERAGE_SEK = "3";
  const me = trainer("tp", "eva");
  for (let i = 0; i < 2; i++) assert.equal((await handler.suggest(me, ask(), deps())).status, 200);
  const st = await handler.status(me, { client: fixture.fakeClient() });
  assert.deepEqual([st.body.tier, st.body.used, st.body.included, st.body.priceSek], ["premium", 2, 2, 3]);
  const no = await handler.suggest(me, ask(), deps());
  assert.deepEqual([no.status, no.body.error, no.body.priceSek], [402, "confirmExtra", 3]);
  const yes = await handler.suggest(me, { ...ask(), confirmExtra: true }, deps());
  assert.equal(yes.status, 200);
  assert.equal(yes.body.used, 3);
  const logged = await usage.aiUsage().requests("tp");
  assert.deepEqual(logged.map(x => x.extra), [true, false, false]);
  // unlimited never asks and shows no count
  const un = await handler.suggest(trainer("first", "fia"), ask(), deps());
  assert.equal(un.status, 200);
  assert.equal(un.body.used, undefined);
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
