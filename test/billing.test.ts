import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* The AI coach's usage (billing.ts) on the file store, Stripe's API stubbed: counted per team
   and month; only Premium (tier "premium") with a Stripe customer is billed, and only beyond
   the monthly quota, through one meter event per report; nothing without a key. */
process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
delete process.env.DATABASE_URL;
delete process.env.APP_PASSWORD;

let Bl: typeof import("../src/lib/billing");
let P: typeof import("../src/lib/plans");
const sent: Record<string, string>[] = [];

before(async () => {
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-billing-")));
  Bl = await import("../src/lib/billing");
  P = await import("../src/lib/plans");
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    assert.equal(String(url), "https://api.stripe.com/v1/billing/meter_events");
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer sk_test_k");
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
  P.plans().applyStripe(team, { plan: { status, ends: status === "cancelled" ? "2099-01-01" : null }, tier, customer: "cus_" + team, subscription: "sub_" + team, eventAt: 1, reason: "test" });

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
    { event_name: "ai_proposal", "payload[stripe_customer_id]": "cus_pt", "payload[value]": "1", identifier: "ai:pt:2026-12:4" },
    { event_name: "ai_proposal", "payload[stripe_customer_id]": "cus_pt", "payload[value]": "2", identifier: "ai:pt:2026-12:6" },
  ]);
  // a new month (Stockholm) starts from zero
  assert.deepEqual(await Bl.reportAiUsage("pt", 1, new Date("2026-12-31T23:30:00Z")), { used: 1, included: 3, billed: 0 });
  assert.equal(await Bl.aiUsage("pt", now), 6);
  // cancelled but still paid for: still billed beyond the quota; the meter's name from env
  process.env.STRIPE_AI_METER_EVENT = "lovtac_ai";
  await stripeTeam("pc", "premium", "cancelled");
  await Bl.reportAiUsage("pc", 4, now);
  assert.deepEqual(sent.slice(2), [{ event_name: "lovtac_ai", "payload[stripe_customer_id]": "cus_pc", "payload[value]": "1", identifier: "ai:pc:2026-12:4" }]);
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

test("a failed meter event is logged, never thrown; the usage stays counted", async () => {
  await stripeTeam("pf", "premium");
  const ok = globalThis.fetch;
  const errors = console.error;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "no" } }), { status: 400 })) as typeof fetch;
  console.error = () => {};
  try { assert.deepEqual(await Bl.reportAiUsage("pf", 5), { used: 5, included: 3, billed: 0 }); }
  finally { globalThis.fetch = ok; console.error = errors; }
});
