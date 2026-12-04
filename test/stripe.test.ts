import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* Stripe (stripe.ts) and its webhook (app/api/stripe/webhook) on the file store:
   - the signature: valid, wrong secret, too old or too new, tampered body, several v1;
   - what each event does to a team's plan (pure), the operator's premium kept;
   - the webhook end to end: signed only, each event once, a late older event changes nothing,
     a failure gives the event back for Stripe's retry, history and log written. */
process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
delete process.env.DATABASE_URL;
delete process.env.APP_PASSWORD;
const SECRET = "whsec_test_secret_123";

let S: typeof import("../src/lib/stripe");
let A: typeof import("../src/lib/access");
let P: typeof import("../src/lib/plans");
let L: typeof import("../src/lib/platformlog");
let hook: typeof import("../src/app/api/stripe/webhook/route");
let B: string; // a team

before(async () => {
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-stripe-")));
  S = await import("../src/lib/stripe");
  A = await import("../src/lib/access");
  P = await import("../src/lib/plans");
  L = await import("../src/lib/platformlog");
  hook = await import("../src/app/api/stripe/webhook/route");
  const u = await (await import("../src/lib/users")).usersReady();
  B = (await u.createTeam({ name: "Betalande laget", clubId: await u.createClub("Betal BK") })).id;
});

const sign = (body: string, secret = SECRET, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

/* ---------- the signature ---------- */

test("signature: valid; wrong secret, old or future time, tampered body, junk: refused", () => {
  const body = JSON.stringify({ id: "evt_1", type: "invoice.paid" });
  const now = 1_800_000_000;
  assert.equal(S.verifySignature(body, sign(body, SECRET, now), SECRET, now), true);
  assert.equal(S.verifySignature(body, sign(body, SECRET, now - 299), SECRET, now), true); // within 5 minutes
  assert.equal(S.verifySignature(body, sign(body, "whsec_other", now), SECRET, now), false);
  assert.equal(S.verifySignature(body, sign(body, SECRET, now - 301), SECRET, now), false); // replayed later
  assert.equal(S.verifySignature(body, sign(body, SECRET, now + 301), SECRET, now), false);
  assert.equal(S.verifySignature(body.replace("evt_1", "evt_2"), sign(body, SECRET, now), SECRET, now), false);
  assert.equal(S.verifySignature(body + " ", sign(body, SECRET, now), SECRET, now), false);
  // the signed time can't be swapped: it is part of what is signed
  const other = sign(body, SECRET, now).replace(`t=${now}`, `t=${now - 10}`);
  assert.equal(S.verifySignature(body, other, SECRET, now), false);
  // several v1 (a secret being rolled): one right one is enough; v0 never counts
  const good = sign(body, SECRET, now).split(",")[1];
  assert.equal(S.verifySignature(body, `t=${now},v1=${"0".repeat(64)},${good}`, SECRET, now), true);
  assert.equal(S.verifySignature(body, `t=${now},v0=${good.slice(3)}`, SECRET, now), false);
  for (const h of [null, "", "t=abc,v1=xyz", `v1=${good.slice(3)}`, `t=${now}`, `t=${now},v1=${good.slice(3, 20)}`]) {
    assert.equal(S.verifySignature(body, h, SECRET, now), false, String(h));
  }
  assert.equal(S.verifySignature(body, sign(body, "", now), "", now), false); // no secret: nothing passes
});

/* ---------- what an event does ---------- */

const TODAY = "2026-12-04";
const NO: import("../src/lib/plans").Billing = { customer: null, subscription: null, eventAt: null };
const MINE: import("../src/lib/plans").Billing = { customer: "cus_1", subscription: "sub_1", eventAt: 1 };
const ev = (type: string, object: Record<string, unknown>, created = 1_800_000_000) => ({ id: "evt_x", type, created, data: { object } });
const change = (e: ReturnType<typeof ev>, status: import("../src/lib/access").Status = "basic", ends: string | null = null, billing = MINE) =>
  S.stripeChange(e, { status, ends }, billing, TODAY);
const planOf = (c: ReturnType<typeof change>) => (c ? c.plan : "none");

test("events: checkout, subscription states, invoices map onto the plan", () => {
  // a paid Checkout Session: premium, and the team's customer and subscription
  const paid = change(ev("checkout.session.completed", { mode: "subscription", payment_status: "paid", customer: "cus_1", subscription: "sub_1", client_reference_id: "t1" }), "basic", null, NO);
  assert.deepEqual(paid, { customer: "cus_1", subscription: "sub_1", tier: null, eventAt: 1_800_000_000, eventId: "evt_x", reason: "checkout.session.completed", plan: { status: "premium", ends: null } });
  assert.equal(planOf(change(ev("checkout.session.completed", { mode: "subscription", payment_status: "unpaid", customer: "cus_1", client_reference_id: "t1" }))), null); // ids only
  assert.equal(change(ev("checkout.session.completed", { mode: "subscription", payment_status: "paid", customer: "cus_1" }), "basic", null, NO), null); // not one of ours
  assert.equal(change(ev("checkout.session.completed", { mode: "payment", payment_status: "paid" })), null);
  // subscription: active, set to cancel (at the period's end, either API version), past due, ended
  const sub = (o: Record<string, unknown>, type = "customer.subscription.updated") => ev(type, { id: "sub_1", customer: "cus_1", ...o });
  assert.deepEqual(planOf(change(sub({ status: "active" }, "customer.subscription.created"))), { status: "premium", ends: null });
  assert.deepEqual(planOf(change(sub({ status: "trialing" }))), { status: "premium", ends: null });
  const end = Date.parse("2027-01-04T10:00:00Z") / 1000;
  assert.deepEqual(planOf(change(sub({ status: "active", cancel_at_period_end: true, current_period_end: end }), "premium")), { status: "cancelled", ends: "2027-01-04" });
  assert.deepEqual(planOf(change(sub({ status: "active", cancel_at_period_end: true, items: { data: [{ current_period_end: end }] } }), "premium")), { status: "cancelled", ends: "2027-01-04" });
  assert.deepEqual(planOf(change(sub({ status: "active", cancel_at: end }), "premium")), { status: "cancelled", ends: "2027-01-04" });
  // cancelled again: back to premium (the coach changed his mind)
  assert.deepEqual(planOf(change(sub({ status: "active", cancel_at_period_end: false }), "cancelled", "2027-01-04")), { status: "premium", ends: null });
  assert.deepEqual(planOf(change(sub({ status: "past_due" }), "premium")), { status: "past_due", ends: A.addDays(TODAY, A.GRACE_DAYS) });
  assert.deepEqual(planOf(change(sub({ status: "unpaid" }), "premium")), { status: "past_due", ends: A.addDays(TODAY, A.GRACE_DAYS) });
  for (const s of ["canceled", "incomplete_expired", "paused"]) assert.deepEqual(planOf(change(sub({ status: s }), "premium")), { status: "basic", ends: null }, s);
  assert.equal(planOf(change(sub({ status: "incomplete" }))), null);
  assert.deepEqual(planOf(change(sub({ status: "canceled" }, "customer.subscription.deleted"), "cancelled", "2027-01-04")), { status: "basic", ends: null });
  // invoices: a failed renewal starts the grace once; a paid one ends it
  const inv = (type: string) => ev(type, { customer: "cus_1", subscription: "sub_1" });
  assert.deepEqual(planOf(change(inv("invoice.payment_failed"), "premium")), { status: "past_due", ends: "2026-12-11" });
  assert.deepEqual(planOf(change(inv("invoice.payment_failed"), "past_due", "2026-12-08")), { status: "past_due", ends: "2026-12-08" }); // never restarted
  assert.equal(planOf(change(inv("invoice.payment_failed"), "basic")), null);
  assert.deepEqual(planOf(change(inv("invoice.paid"), "past_due", "2026-12-08")), { status: "premium", ends: null });
  assert.equal(planOf(change(inv("invoice.paid"), "premium")), null);
  // the newer API: the invoice's subscription under parent
  const newer = ev("invoice.payment_failed", { customer: "cus_1", parent: { subscription_details: { subscription: "sub_1", metadata: { team: "t1" } } } });
  assert.deepEqual(S.eventRefs(newer), { team: "t1", customer: "cus_1", subscription: "sub_1" });
  assert.equal(change(ev("charge.refunded", {})), null);
});

test("events: an old subscription changes nothing; only Lovtac's subscriptions grant or are adopted", () => {
  const prices = { premium: "price_p", unlimited: "price_u" };
  const old = (o: Record<string, unknown>, type = "customer.subscription.updated") => ev(type, { id: "sub_old", customer: "cus_1", ...o });
  assert.equal(change(old({ status: "canceled" }, "customer.subscription.deleted"), "premium"), null);
  assert.equal(change(old({ status: "past_due" }), "premium"), null);
  assert.equal(change(ev("invoice.payment_failed", { customer: "cus_1", subscription: "sub_old" }), "premium"), null);
  // invoices count only for the team's own subscription (none stored: nothing)
  assert.equal(change(ev("invoice.payment_failed", { customer: "cus_1", subscription: "sub_1" }), "premium", null, NO), null);
  // a new running subscription of ours becomes the team's: our metadata, or one of our prices
  const fresh = change(old({ status: "active", metadata: { team: "t1" } }), "basic");
  assert.deepEqual([fresh?.subscription, fresh?.plan], ["sub_old", { status: "premium", ends: null }]);
  const byPrice = S.stripeChange(old({ status: "active", items: { data: [{ price: { id: "price_u" } }] } }), { status: "basic", ends: null }, NO, TODAY, prices);
  assert.deepEqual([byPrice?.subscription, byPrice?.tier, byPrice?.plan], ["sub_old", "premium_unlimited", { status: "premium", ends: null }]);
  // any other active subscription on the customer (made by hand, another product): nothing, no ids
  assert.equal(S.stripeChange(old({ status: "active", items: { data: [{ price: { id: "price_other" } }] } }), { status: "basic", ends: null }, NO, TODAY, prices), null);
  assert.equal(change(old({ status: "active" }), "basic", null, NO), null);
  assert.equal(S.ours(old({ status: "active" }), prices), false);
  assert.equal(S.ours(ev("checkout.session.completed", { client_reference_id: "t1" }), prices), true);
});

test("events: while the operator's premium runs, Stripe stores ids and tier but leaves the status", () => {
  const mine = (o: Record<string, unknown>, type = "customer.subscription.updated") => ev(type, { id: "sub_1", customer: "cus_1", metadata: { team: "t1", tier: "premium" }, ...o });
  const end = Date.parse("2027-01-04T10:00:00Z") / 1000;
  // a gift (dated or for good): nothing Stripe says changes the status, but the ids and tier are kept
  for (const ends of [null, "2027-03-01"]) {
    for (const e of [mine({ status: "active" }), mine({ status: "active", cancel_at: end }), mine({ status: "past_due" }), mine({ status: "canceled" }, "customer.subscription.deleted"),
      ev("checkout.session.completed", { mode: "subscription", payment_status: "paid", customer: "cus_1", subscription: "sub_1", client_reference_id: "t1", metadata: { tier: "premium" } })]) {
      const c = change(e, "gift", ends, NO);
      assert.ok(c, `${e.type} ${ends}`);
      assert.deepEqual([c!.plan, c!.subscription, c!.customer, c!.tier], [null, "sub_1", "cus_1", "premium"], `${e.type} ${ends}`);
    }
  }
  // a renewal and then a cancel on a gift: the gift stays through both
  assert.equal(planOf(change(mine({ status: "active" }), "gift")), null);
  assert.equal(planOf(change(mine({ status: "canceled" }, "customer.subscription.deleted"), "gift")), null);
  // a trial: replaced only by paid Premium; never by cancelled, past_due or basic
  assert.deepEqual(planOf(change(mine({ status: "active" }), "trial", "2027-03-01")), { status: "premium", ends: null });
  assert.deepEqual(planOf(change(ev("checkout.session.completed", { mode: "subscription", payment_status: "paid", customer: "cus_1", subscription: "sub_1", client_reference_id: "t1" }), "trial", "2027-03-01", NO)), { status: "premium", ends: null });
  assert.equal(planOf(change(mine({ status: "active", cancel_at: end }), "trial", "2027-03-01")), null);
  assert.equal(planOf(change(mine({ status: "past_due" }), "trial", "2027-03-01")), null);
  assert.equal(planOf(change(mine({ status: "canceled" }, "customer.subscription.deleted"), "trial", "2027-03-01")), null);
  // once the operator's premium has run out, Stripe's statuses apply as for anyone
  assert.deepEqual(planOf(change(mine({ status: "active" }), "gift", "2026-11-01")), { status: "premium", ends: null });
  assert.deepEqual(planOf(change(mine({ status: "canceled" }, "customer.subscription.deleted"), "trial", "2026-11-01")), { status: "basic", ends: null });
});

test("events: only the shape of a real event is read", () => {
  assert.equal(S.parseEvent(null), null);
  assert.equal(S.parseEvent({ id: "x", type: "invoice.paid", created: 1, data: { object: {} } }), null); // not evt_
  assert.equal(S.parseEvent({ id: "evt_1", type: "invoice.paid", created: "1", data: { object: {} } }), null);
  assert.equal(S.parseEvent({ id: "evt_1", type: "invoice.paid", created: 1, data: { object: [] } }), null);
  assert.deepEqual(S.parseEvent({ id: "evt_1", type: "invoice.paid", created: 1.5, data: { object: { a: 1 } }, extra: true }),
    { id: "evt_1", type: "invoice.paid", created: 1, data: { object: { a: 1 } } });
  assert.equal(S.stripeConfig({ STRIPE_SECRET_KEY: "sk_test_1" }), null); // no price: not set up
  assert.deepEqual(S.stripeConfig({ STRIPE_SECRET_KEY: " sk_test_1 ", STRIPE_PRICE_ID: "price_1" }),
    { secretKey: "sk_test_1", priceId: "price_1", priceUnlimited: null, priceOverage: null, meterEvent: "ai_proposal", test: true });
  assert.equal(S.dashboardUrl("customers", "cus_1", { STRIPE_SECRET_KEY: "sk_live_1" }), "https://dashboard.stripe.com/customers/cus_1");
  assert.equal(S.dashboardUrl("subscriptions", "sub_1", { STRIPE_SECRET_KEY: "sk_test_1" }), "https://dashboard.stripe.com/test/subscriptions/sub_1");
});

test("tiers: from a subscription's prices, else our metadata; gift is unlimited, trial is Premium", () => {
  const prices = { premium: "price_p", unlimited: "price_u" };
  const sub = (items: string[], metadata: Record<string, string> = {}) =>
    ev("customer.subscription.updated", { id: "sub_1", customer: "cus_1", status: "active", metadata, items: { data: items.map(p => ({ id: "si_" + p, price: { id: p } })) } });
  assert.equal(S.tierOf(sub(["price_p", "price_ai"]), prices), "premium");
  assert.equal(S.tierOf(sub(["price_u"], { tier: "premium" }), prices), "premium_unlimited"); // switched in the portal: the price wins
  assert.equal(S.tierOf(sub(["price_other"], { tier: "premium_unlimited" }), prices), "premium_unlimited");
  assert.equal(S.tierOf(sub(["price_other"], { tier: "gold" }), prices), null);
  assert.equal(S.tierOf(ev("checkout.session.completed", { metadata: { tier: "premium_unlimited" } }), prices), "premium_unlimited");
  assert.equal(S.tierOf(ev("invoice.paid", {}), prices), null);
  assert.equal(S.stripeChange(sub(["price_u"]), { status: "premium", ends: null }, MINE, TODAY, prices)?.tier, "premium_unlimited");
  // premiumTier's rules
  const tier = (status: string, ends: string | null, t: string | null = null) => A.premiumOf({ status, ends, tier: t }, TODAY).tier;
  assert.equal(tier("basic", null, "premium_unlimited"), null);
  assert.equal(tier("premium", null), "premium"); // no tier stored: Premium
  assert.equal(tier("premium", null, "premium_unlimited"), "premium_unlimited");
  assert.equal(tier("cancelled", "2027-01-01", "premium_unlimited"), "premium_unlimited");
  assert.equal(tier("cancelled", "2026-01-01", "premium_unlimited"), null); // run out
  assert.equal(tier("gift", null), "premium_unlimited");
  assert.equal(tier("free", null), "premium_unlimited"); // the old "free"
  assert.equal(tier("trial", "2027-01-01", "premium_unlimited"), "premium");
});

/* ---------- the webhook ---------- */

let n = 0;
const event = (type: string, object: Record<string, unknown>, created = 1_800_000_000 + ++n) => ({ id: `evt_${n}_${type.replace(/\W/g, "")}`, type, created, data: { object } });
async function post(e: unknown, opts: { secret?: string; header?: string | null; body?: string } = {}) {
  const body = opts.body ?? JSON.stringify(e);
  const headers: Record<string, string> = { "content-type": "application/json" };
  const h = opts.header === undefined ? sign(body, opts.secret) : opts.header;
  if (h !== null) headers["stripe-signature"] = h;
  const r = await hook.POST(new Request("http://localhost:3000/api/stripe/webhook", { method: "POST", headers, body }));
  return { status: r.status, json: await r.json() as Record<string, unknown> };
}
const plan = async () => A.teamPlan(B);

test("webhook: unsigned, wrongly signed or unconfigured: nothing happens", async () => {
  const e = event("checkout.session.completed", { mode: "subscription", payment_status: "paid", client_reference_id: B, customer: "cus_B", subscription: "sub_B" });
  delete process.env.STRIPE_WEBHOOK_SECRET;
  assert.equal((await post(e)).status, 503);
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  assert.equal((await post(e, { header: null })).status, 400);
  assert.equal((await post(e, { secret: "whsec_wrong" })).status, 400);
  const body = JSON.stringify(e);
  assert.equal((await post(e, { body: body.replace(B, "first"), header: sign(body) })).status, 400); // tampered
  assert.equal((await post(e, { header: sign(body, SECRET, Math.floor(Date.now() / 1000) - 600) })).status, 400); // replayed
  assert.equal((await post(null, { body: "not json" })).status, 400);
  assert.deepEqual(await plan(), A.DEFAULT_PLAN);
  assert.equal((await P.plans().get(B)), null);
});

test("webhook: checkout to premium, each event once, failed payment's grace, paid again, cancel, end", async () => {
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  const today = A.todayIn();
  const done = event("checkout.session.completed", { mode: "subscription", payment_status: "paid", client_reference_id: B, customer: "cus_B", subscription: "sub_B" });
  assert.deepEqual(await post(done), { status: 200, json: { ok: true } });
  assert.deepEqual(await plan(), { status: "premium", ends: null });
  assert.deepEqual((await P.plans().get(B))!.stripe, { customer: "cus_B", subscription: "sub_B", eventAt: done.created, eventId: done.id });
  assert.equal(await A.hasPremium(B), true);
  // the same event again (Stripe retries): nothing more
  const history = (await P.plans().history(B)).length;
  assert.deepEqual(await post(done), { status: 200, json: { duplicate: true } });
  assert.equal((await P.plans().history(B)).length, history);
  // later events find the team by its subscription or customer (no team in them)
  const failed = event("invoice.payment_failed", { customer: "cus_B", subscription: "sub_B" });
  await post(failed);
  assert.deepEqual(await plan(), { status: "past_due", ends: A.addDays(today, A.GRACE_DAYS) });
  assert.equal(await A.hasPremium(B), true); // the grace
  assert.equal(await A.hasPremium(B, new Date(Date.now() + (A.GRACE_DAYS + 2) * 86400_000)), false); // then Gratis
  await post(event("customer.subscription.updated", { id: "sub_B", customer: "cus_B", status: "past_due" }));
  assert.deepEqual(await plan(), { status: "past_due", ends: A.addDays(today, A.GRACE_DAYS) }); // the grace doesn't restart
  // an older event that arrives late changes nothing
  await post(event("customer.subscription.updated", { id: "sub_B", customer: "cus_B", status: "active" }, done.created - 100));
  assert.equal((await plan()).status, "past_due");
  await post(event("invoice.paid", { customer: "cus_B", subscription: "sub_B" }));
  assert.deepEqual(await plan(), { status: "premium", ends: null });
  const end = Math.floor(Date.now() / 1000) + 20 * 86400;
  await post(event("customer.subscription.updated", { id: "sub_B", customer: "cus_B", status: "active", cancel_at_period_end: true, current_period_end: end }));
  assert.deepEqual(await plan(), { status: "cancelled", ends: S.dateOf(end) });
  assert.equal(await A.hasPremium(B), true);
  // an old subscription's end is not this one's
  await post(event("customer.subscription.deleted", { id: "sub_older", customer: "cus_B", status: "canceled" }));
  assert.equal((await plan()).status, "cancelled");
  await post(event("customer.subscription.deleted", { id: "sub_B", customer: "cus_B", status: "canceled" }));
  assert.deepEqual(await plan(), A.DEFAULT_PLAN);
  assert.equal(await A.hasPremium(B), false);
  // the history says what Stripe did, by "stripe"; the log has every event
  const h = await P.plans().history(B);
  assert.deepEqual(h.map(x => [x.status, x.reason, x.by]), [
    ["basic", "customer.subscription.deleted", "stripe"],
    ["cancelled", "customer.subscription.updated", "stripe"],
    ["premium", "invoice.paid", "stripe"],
    ["past_due", "invoice.payment_failed", "stripe"],
    ["premium", "checkout.session.completed", "stripe"],
  ]);
  const log = await L.platformLog().query({ event: "stripe" }, 50);
  assert.ok(log.length >= 7);
  assert.ok(log.every(e => e.name === "stripe" && e.detail?.team === B));
  // the customer stays the team's, for the next Checkout
  assert.equal((await P.plans().get(B))!.stripe.customer, "cus_B");
});

test("webhook: an unknown team or event type is ignored; a failure is given back for the retry", async () => {
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  assert.deepEqual((await post(event("checkout.session.completed", { mode: "subscription", payment_status: "paid", client_reference_id: "no-such-team", customer: "cus_X" }))).json, { ignored: "no team" });
  assert.equal(await P.plans().teamOfStripe({ customer: "cus_X", subscription: null }), null);
  assert.deepEqual((await post(event("charge.refunded", { customer: "cus_B" }))).json, { ignored: true });
  // applying fails once: 500 and the event is free again; Stripe's retry then works
  const store = P.plans();
  const real = store.applyStripe;
  store.applyStripe = async () => { throw new Error("db down"); };
  const e = event("checkout.session.completed", { mode: "subscription", payment_status: "paid", client_reference_id: B, customer: "cus_B", subscription: "sub_B2" });
  const errors = console.error;
  console.error = () => {};
  try { assert.equal((await post(e)).status, 500); }
  finally { store.applyStripe = real; console.error = errors; }
  assert.deepEqual(await plan(), A.DEFAULT_PLAN);
  assert.deepEqual(await post(e), { status: 200, json: { ok: true } });
  assert.deepEqual(await plan(), { status: "premium", ends: null });
  assert.equal((await P.plans().get(B))!.stripe.subscription, "sub_B2");
});

test("webhook: a claim that never finished (a killed function) is taken by Stripe's retry after a minute; a finished one never", async () => {
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  const store = P.plans();
  const e = event("customer.subscription.updated", { id: "sub_B2", customer: "cus_B", status: "active", cancel_at: Math.floor(Date.now() / 1000) + 9 * 86400 });
  assert.equal(await store.claimEvent(e.id, e.type), true); // claimed, then the function died
  assert.deepEqual((await post(e)).json, { duplicate: true }); // still being handled, as far as anyone knows
  // a minute later the claim is stale: the retry handles it
  const file = join(process.cwd(), ".data", "plans.json");
  const { readFileSync, writeFileSync } = await import("node:fs");
  const d = JSON.parse(readFileSync(file, "utf8"));
  d.stripeEvents[e.id].at = new Date(Date.now() - (P.CLAIM_STALE_S + 1) * 1000).toISOString();
  writeFileSync(file, JSON.stringify(d));
  assert.deepEqual((await post(e)).json, { ok: true });
  assert.equal((await plan()).status, "cancelled");
  // handled: never again, however old
  const d2 = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(d2.stripeEvents[e.id].done);
  d2.stripeEvents[e.id].at = new Date(Date.now() - 86400_000).toISOString();
  writeFileSync(file, JSON.stringify(d2));
  assert.deepEqual((await post(e)).json, { duplicate: true });
  // a failed release is logged, not swallowed: the claim stays and is stale after a minute
  const real = store.applyStripe, rel = store.releaseEvent;
  store.applyStripe = async () => { throw new Error("db down"); };
  store.releaseEvent = async () => { throw new Error("db still down"); };
  const logged: unknown[] = [];
  const errors = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
  const f = event("invoice.paid", { customer: "cus_B", subscription: "sub_B2" });
  try { assert.equal((await post(f)).status, 500); }
  finally { store.applyStripe = real; store.releaseEvent = rel; console.error = errors; }
  assert.ok(logged.some(l => String(l).includes("release failed")));
  assert.deepEqual((await post(f)).json, { duplicate: true });
});
