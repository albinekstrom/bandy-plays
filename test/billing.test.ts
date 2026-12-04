import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* The AI coach's usage (billing.ts) on the file store, Stripe's API stubbed: counted per team
   and month; only paid Premium (tier "premium", a Stripe customer) is billed, only beyond the
   monthly quota of proposals made while on it, through one meter event per report; a failed
   event is tried twice, then kept and resent; nothing without a key. */
process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
delete process.env.DATABASE_URL;
delete process.env.APP_PASSWORD;

let Bl: typeof import("../src/lib/billing");
let P: typeof import("../src/lib/plans");
const sent: Record<string, string>[] = [];
let failNext = 0; // the next n meter events fail

before(async () => {
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-billing-")));
  Bl = await import("../src/lib/billing");
  P = await import("../src/lib/plans");
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    assert.equal(String(url), "https://api.stripe.com/v1/billing/meter_events");
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer sk_test_k");
    if (failNext > 0) { failNext--; return new Response(JSON.stringify({ error: { message: "stripe down" } }), { status: 500 }); }
    sent.push(Object.fromEntries(new URLSearchParams(String(init?.body))));
    return new Response(JSON.stringify({ object: "billing.meter_event" }), { status: 200 });
  }) as typeof fetch;
});
beforeEach(() => {
  sent.length = 0;
  process.env.STRIPE_SECRET_KEY = "sk_test_k";
  process.env.STRIPE_PRICE_ID = "price_p";
  process.env.AI_QUOTA_INCLUDED = "3";
  delete process.env.STRIPE_AI_METER_EVENT;
});

const stripeTeam = async (team: string, tier: "premium" | "premium_unlimited", status: "premium" | "cancelled" = "premium") =>
  P.plans().applyStripe(team, { plan: { status, ends: status === "cancelled" ? "2099-01-01" : null }, tier, customer: "cus_" + team, subscription: "sub_" + team, eventAt: ++at, eventId: `evt_${at}`, reason: "test" });
let at = 0;

test("beyondQuota: only the part of this report past the quota", () => {
  assert.equal(Bl.beyondQuota(3, 1, 3), 0);
  assert.equal(Bl.beyondQuota(4, 1, 3), 1);
  assert.equal(Bl.beyondQuota(5, 3, 3), 2); // 3 → 5 with 3 included: 2 beyond
  assert.equal(Bl.beyondQuota(10, 2, 3), 2);
  assert.equal(Bl.beyondQuota(2, 2, 0), 2);
});

test("Premium: the quota is free, each proposal beyond it is one meter event for the team's customer", async () => {
  await stripeTeam("pt", "premium");
  const now = new Date("2026-12-04T12:00:00Z");
  for (let i = 1; i <= 3; i++) assert.deepEqual(await Bl.reportAiUsage("pt", 1, now), { used: i, included: 3, billed: 0 });
  assert.equal(sent.length, 0);
  assert.deepEqual(await Bl.reportAiUsage("pt", 1, now), { used: 4, included: 3, billed: 1 });
  assert.deepEqual(await Bl.reportAiUsage("pt", 2, now), { used: 6, included: 3, billed: 2 });
  assert.deepEqual(sent, [
    { event_name: "ai_proposal", "payload[stripe_customer_id]": "cus_pt", "payload[value]": "1", identifier: "ai:pt:2026-12:p4" },
    { event_name: "ai_proposal", "payload[stripe_customer_id]": "cus_pt", "payload[value]": "2", identifier: "ai:pt:2026-12:p6" },
  ]);
  // a new month (Stockholm) starts from zero
  assert.deepEqual(await Bl.reportAiUsage("pt", 1, new Date("2026-12-31T23:30:00Z")), { used: 1, included: 3, billed: 0 });
  assert.equal(await Bl.aiUsage("pt", now), 6);
  // cancelled but still paid for: still billed beyond the quota; the meter's name from env
  process.env.STRIPE_AI_METER_EVENT = "lovtac_ai";
  await stripeTeam("pc", "premium", "cancelled");
  await Bl.reportAiUsage("pc", 4, now);
  assert.deepEqual(sent.slice(2), [{ event_name: "lovtac_ai", "payload[stripe_customer_id]": "cus_pc", "payload[value]": "1", identifier: "ai:pc:2026-12:p4" }]);
});

test("never billed: Obegränsad, Fri premium, a trial, Gratis, or without a Stripe key", async () => {
  const now = new Date("2026-12-04T12:00:00Z");
  await stripeTeam("pu", "premium_unlimited");
  assert.deepEqual(await Bl.reportAiUsage("pu", 10, now), { used: 10, included: null, billed: 0 });
  await P.plans().set("pg", { status: "gift", ends: null }, "olof", "gift");
  assert.deepEqual(await Bl.reportAiUsage("pg", 10, now), { used: 10, included: null, billed: 0 });
  await P.plans().set("ptr", { status: "trial", ends: "2099-01-01" }, "olof", "trial");
  assert.deepEqual(await Bl.reportAiUsage("ptr", 10, now), { used: 10, included: 3, billed: 0 }); // Premium's quota, no customer
  assert.deepEqual(await Bl.reportAiUsage("nobody", 10, now), { used: 10, included: null, billed: 0 });
  await stripeTeam("pk", "premium");
  delete process.env.STRIPE_SECRET_KEY;
  assert.deepEqual(await Bl.reportAiUsage("pk", 10, now), { used: 10, included: 3, billed: 0 });
  assert.equal(sent.length, 0);
  await assert.rejects(Bl.reportAiUsage("pk", 0, now));
  await assert.rejects(Bl.reportAiUsage("pk", 1.5, now));
});

test("the quota counts only proposals made on paid Premium: a team moving to Premium mid-month gets all of it", async () => {
  const now = new Date("2026-12-10T12:00:00Z");
  // on Obegränsad first: 5 proposals, none billed
  await stripeTeam("pm", "premium_unlimited");
  assert.deepEqual(await Bl.reportAiUsage("pm", 5, now), { used: 5, included: null, billed: 0 });
  // then Premium: its 3 included are all still there
  await stripeTeam("pm", "premium");
  assert.deepEqual(await Bl.reportAiUsage("pm", 3, now), { used: 8, included: 3, billed: 0 });
  assert.deepEqual(await Bl.reportAiUsage("pm", 1, now), { used: 9, included: 3, billed: 1 });
  assert.deepEqual(sent.at(-1), { event_name: "ai_proposal", "payload[stripe_customer_id]": "cus_pm", "payload[value]": "1", identifier: "ai:pm:2026-12:p4" });
  // a trial's proposals don't use up the quota either
  await P.plans().set("ptq", { status: "trial", ends: "2099-01-01" }, "olof", "trial");
  await Bl.reportAiUsage("ptq", 3, now);
  await stripeTeam("ptq", "premium");
  assert.deepEqual(await Bl.reportAiUsage("ptq", 3, now), { used: 6, included: 3, billed: 0 });
});

test("aiQuotaState: paid Premium counts what was made on it, a trial every proposal; none for the unlimited tiers and Gratis", async () => {
  const now = new Date("2026-12-10T12:00:00Z");
  await stripeTeam("pq", "premium_unlimited");
  await Bl.reportAiUsage("pq", 2, now); // not on paid Premium: not against the quota
  assert.equal(await Bl.aiQuotaState("pq", now), null);
  await stripeTeam("pq", "premium");
  assert.deepEqual(await Bl.aiQuotaState("pq", now), { used: 0, included: 3, billed: true });
  await Bl.reportAiUsage("pq", 3, now);
  assert.deepEqual(await Bl.aiQuotaState("pq", now), { used: 3, included: 3, billed: true });
  assert.deepEqual(await Bl.aiQuotaState("pq", new Date("2027-01-02T12:00:00Z")), { used: 0, included: 3, billed: true }); // a new month
  await P.plans().set("pqt", { status: "trial", ends: "2099-01-01" }, "olof", "trial");
  await Bl.reportAiUsage("pqt", 2, now);
  assert.deepEqual(await Bl.aiQuotaState("pqt", now), { used: 2, included: 3, billed: false }); // can't be billed
  assert.equal(await Bl.aiQuotaState("nobody", now), null);
});

test("past the quota without the coach's yes: counted, never billed", async () => {
  const now = new Date("2026-12-10T12:00:00Z");
  await stripeTeam("pn", "premium");
  const warn = console.warn;
  console.warn = () => {};
  try {
    await Bl.reportAiUsage("pn", 3, now);
    assert.deepEqual(await Bl.reportAiUsage("pn", 1, now, { confirmed: false }), { used: 4, included: 3, billed: 0 });
    assert.equal(sent.length, 0);
    assert.deepEqual(await Bl.reportAiUsage("pn", 1, now, { confirmed: true }), { used: 5, included: 3, billed: 1 });
    assert.deepEqual(sent.map(x => x.identifier), ["ai:pn:2026-12:p5"]);
  } finally { console.warn = warn; }
});

test("a failed meter event is tried again once; failing twice it is kept, shown and resent with the same identifier", async () => {
  const now = new Date("2026-12-04T12:00:00Z");
  await stripeTeam("pr", "premium");
  await Bl.reportAiUsage("pr", 3, now);
  const errors = console.error;
  console.error = () => {};
  try {
    // one failure: the retry goes through
    failNext = 1;
    assert.deepEqual(await Bl.reportAiUsage("pr", 1, now), { used: 4, included: 3, billed: 1 });
    assert.deepEqual(sent.map(x => x.identifier), ["ai:pr:2026-12:p4"]);
    // two failures: kept for the operator
    failNext = 2;
    assert.deepEqual(await Bl.reportAiUsage("pr", 2, now), { used: 6, included: 3, billed: 0 });
    const kept = await Bl.aiMeterFailures();
    assert.deepEqual(kept.map(f => [f.team, f.customer, f.value, f.identifier]), [["pr", "cus_pr", 2, "ai:pr:2026-12:p6"]]);
    assert.match(kept[0].error, /stripe down/);
    // resent while Stripe still fails: stays
    failNext = 1;
    assert.deepEqual(await Bl.resendAiFailures(), { sent: 0, failed: 1 });
    assert.equal((await Bl.aiMeterFailures()).length, 1);
    // resent: the same identifier (Stripe counts it once), then gone from the list
    assert.deepEqual(await Bl.resendAiFailures(), { sent: 1, failed: 0 });
    assert.deepEqual(sent.at(-1), { event_name: "ai_proposal", "payload[stripe_customer_id]": "cus_pr", "payload[value]": "2", identifier: "ai:pr:2026-12:p6" });
    assert.deepEqual(await Bl.aiMeterFailures(), []);
  } finally { console.error = errors; failNext = 0; }
});

test("a failed meter event is logged, never thrown; the usage stays counted", async () => {
  await stripeTeam("pf", "premium");
  const ok = globalThis.fetch;
  const errors = console.error;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "no" } }), { status: 400 })) as typeof fetch;
  console.error = () => {};
  try { assert.deepEqual(await Bl.reportAiUsage("pf", 5), { used: 5, included: 3, billed: 0 }); }
  finally { globalThis.fetch = ok; console.error = errors; }
});
