/* Stripe, without its SDK: a few plain form POSTs (Checkout Session, Billing Portal session, a
   tier switch on the subscription, a meter event) and the webhook's signature check
   (HMAC-SHA256, node:crypto). The SDK would add a large dependency for that, and pin its own
   API version.

   Env: STRIPE_SECRET_KEY; STRIPE_PRICE_ID (Premium, 59 kr/month); STRIPE_PRICE_ID_UNLIMITED
   (Premium Obegränsad); STRIPE_PRICE_ID_AI_OVERAGE (the metered price for AI proposals beyond
   Premium's quota, added to a Premium subscription as its second item); STRIPE_AI_METER_EVENT
   (the meter's event name, default ai_proposal); STRIPE_WEBHOOK_SECRET. Without the key or
   STRIPE_PRICE_ID (local dev, previews) /premium says payments aren't set up, without the
   webhook secret the webhook answers 503, without STRIPE_PRICE_ID_UNLIMITED Obegränsad can't
   be bought; nothing else changes.

   What an event does to a team (stripeChange, pure): see the comment on it. The webhook
   (app/api/stripe/webhook) verifies, claims the event id once (plans.ts), finds the team and
   applies the change. Nothing from an event is trusted unless its signature checks out. */
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { GRACE_DAYS, addDays, isTier, normalStatus, premiumOf, todayIn, type Plan, type Tier } from "./access";
import type { Billing, StripeChange } from "./plans";
import type { ClubBilling, ClubStripeChange, Quantities } from "./clubs";

export type StripeConfig = {
  secretKey: string; priceId: string; priceUnlimited: string | null; priceOverage: string | null; meterEvent: string; test: boolean;
};
type Env = Record<string, string | undefined>;
const envOf = (env: Env, k: string) => env[k]?.trim() || null;

/** Checkout and the portal: the key and Premium's price, else null (payments not set up). */
export function stripeConfig(env: Env = process.env): StripeConfig | null {
  const secretKey = envOf(env, "STRIPE_SECRET_KEY"), priceId = envOf(env, "STRIPE_PRICE_ID");
  if (!secretKey || !priceId) return null;
  return {
    secretKey, priceId,
    priceUnlimited: envOf(env, "STRIPE_PRICE_ID_UNLIMITED"),
    priceOverage: envOf(env, "STRIPE_PRICE_ID_AI_OVERAGE"),
    meterEvent: envOf(env, "STRIPE_AI_METER_EVENT") ?? "ai_proposal",
    test: /^(sk|rk)_test_/.test(secretKey),
  };
}

/** The two tiers' price ids (to tell a subscription's tier from its items). */
export const tierPrices = (env: Env = process.env) => ({ premium: envOf(env, "STRIPE_PRICE_ID"), unlimited: envOf(env, "STRIPE_PRICE_ID_UNLIMITED") });
export type TierPrices = ReturnType<typeof tierPrices>;

/** The webhook's signing secret (whsec_...), or null. */
export const webhookSecret = (env: Record<string, string | undefined> = process.env) => env.STRIPE_WEBHOOK_SECRET?.trim() || null;

/** A customer or subscription in the Stripe dashboard (test mode when the key is a test key). */
export function dashboardUrl(kind: "customers" | "subscriptions", id: string, env: Record<string, string | undefined> = process.env) {
  const test = /^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY?.trim() ?? "");
  return `https://dashboard.stripe.com/${test ? "test/" : ""}${kind}/${encodeURIComponent(id)}`;
}

/* ---------- the webhook's signature ---------- */

/** Seconds a signed event may be away from now (Stripe's own default). */
export const TOLERANCE_S = 300;

/** Does `header` (Stripe-Signature: "t=<unix>,v1=<hex>[,v1=...]") sign exactly `payload` (the
    raw body) with `secret`, at a time within TOLERANCE_S of `now` (seconds)? Every v1 signature
    is compared in constant time; v0 (test-only) signatures are ignored. */
export function verifySignature(payload: string, header: string | null, secret: string, now = Math.floor(Date.now() / 1000), tolerance = TOLERANCE_S): boolean {
  if (!header || !secret) return false;
  let t: number | null = null;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === "t" && /^\d{1,12}$/.test(v)) t = Number(v);
    else if (k === "v1" && /^[0-9a-f]{64}$/.test(v)) sigs.push(v);
  }
  if (t === null || !sigs.length || Math.abs(now - t) > tolerance) return false;
  const want = createHmac("sha256", secret).update(`${t}.${payload}`, "utf8").digest();
  let ok = false;
  for (const s of sigs) ok = timingSafeEqual(want, Buffer.from(s, "hex")) || ok; // all of them, no early exit
  return ok;
}

/* ---------- events ---------- */

export type StripeEvent = { id: string; type: string; created: number; data: { object: Record<string, unknown> } };

export const HANDLED = [
  "checkout.session.completed",
  "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
  "invoice.payment_failed", "invoice.paid",
] as const;
export const handled = (type: string) => (HANDLED as readonly string[]).includes(type);

/** The event, if the (verified) body has its shape. */
export function parseEvent(v: unknown): StripeEvent | null {
  const e = v as Partial<StripeEvent> | null;
  if (!e || typeof e !== "object" || typeof e.id !== "string" || !/^evt_[A-Za-z0-9_]{1,250}$/.test(e.id)) return null;
  if (typeof e.type !== "string" || typeof e.created !== "number" || !Number.isFinite(e.created)) return null;
  const o = e.data?.object;
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  return { id: e.id, type: e.type, created: Math.floor(e.created), data: { object: o as Record<string, unknown> } };
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
/** An id field: a string, or an expanded object's id. */
const idOf = (v: unknown) => str(v) ?? (v && typeof v === "object" ? str((v as { id?: unknown }).id) : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const get = (o: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Record<string | number, unknown>)[k] : undefined), o);

/** What the event names: the team it was made for (our client_reference_id / metadata.team),
    the customer and the subscription. */
/** Is the event about a Lovtac subscription: one of our two tier prices among a subscription's
    items, or the team we put in the metadata (a checkout session: client_reference_id)? A
    subscription that is neither (made by hand in the dashboard, another product) never grants
    premium or becomes a team's. */
export function ours(e: StripeEvent, prices: TierPrices): boolean {
  const o = e.data.object;
  if (str(o.client_reference_id) || str(get(o, "metadata", "team"))) return true;
  if (!e.type.startsWith("customer.subscription.")) return false;
  const items = get(o, "items", "data");
  const ids = Array.isArray(items) ? items.map(it => idOf(get(it, "price"))) : [];
  return ids.some(id => !!id && (id === prices.premium || id === prices.unlimited));
}

export function eventRefs(e: StripeEvent): { team: string | null; customer: string | null; subscription: string | null } {
  const o = e.data.object;
  const team = str(o.client_reference_id) ?? str(get(o, "metadata", "team")) ?? str(get(o, "subscription_details", "metadata", "team"))
    ?? str(get(o, "parent", "subscription_details", "metadata", "team"));
  if (e.type.startsWith("customer.subscription.")) return { team, customer: idOf(o.customer), subscription: idOf(o.id) };
  // a checkout session, or an invoice (older API versions: invoice.subscription; newer: under parent)
  const subscription = idOf(o.subscription) ?? idOf(get(o, "parent", "subscription_details", "subscription"));
  return { team, customer: idOf(o.customer), subscription };
}

/** The tier an event says: a subscription's by its items' prices (a switch in the portal or
    by us changes them), else the tier our Checkout Session put in its metadata; null: none. */
export function tierOf(e: StripeEvent, prices: TierPrices): Tier | null {
  const o = e.data.object;
  if (e.type.startsWith("customer.subscription.")) {
    const items = get(o, "items", "data");
    const ids = Array.isArray(items) ? items.map(it => idOf(get(it, "price"))) : [];
    if (prices.unlimited && ids.includes(prices.unlimited)) return "premium_unlimited";
    if (prices.premium && ids.includes(prices.premium)) return "premium";
  }
  const m = get(o, "metadata", "tier");
  return isTier(m) ? m : null;
}

/** A Unix time as the Stockholm date it falls on. */
export const dateOf = (s: number) => todayIn(new Date(s * 1000));

/** What `e` does to a team whose plan is `plan` (normalised) and Stripe link `billing`, on
    `today`; null: nothing (an event about another subscription, or one that changes nothing).
    - checkout.session.completed: the team's customer and subscription; paid → premium.
    - subscription created/updated: active or trialing → premium, or cancelled (premium through
      the end of the paid period) when it is set to cancel; past_due/unpaid → past_due (premium
      for GRACE_DAYS from the day it first failed: never restarted); canceled, incomplete_expired
      or paused → basic; incomplete → no change.
    - subscription deleted → basic.
    - invoice.payment_failed on premium or cancelled → past_due (as above); invoice.paid on
      past_due → premium.
    Only Lovtac's own subscriptions count (ours(): one of our tier prices, or our metadata).
    Events about a subscription other than the team's own (an old one) change nothing but a
    new active one of ours, which becomes the team's; invoices count only for the team's own
    subscription. While the operator's premium still runs, Stripe stores its ids and tier but
    leaves the status: a gift is never replaced, a trial only by a paid Premium. */
export function stripeChange(e: StripeEvent, plan: Plan, billing: Billing, today: string, prices: TierPrices = tierPrices()): StripeChange | null {
  const o = e.data.object;
  const refs = eventRefs(e);
  const base = { customer: refs.customer, subscription: refs.subscription, tier: tierOf(e, prices), eventAt: e.created, eventId: e.id, reason: e.type };
  const pastDue: Plan = { status: "past_due", ends: plan.status === "past_due" && plan.ends ? plan.ends : addDays(today, GRACE_DAYS) };
  const own = !!billing.subscription && refs.subscription === billing.subscription;
  const other = !!billing.subscription && !!refs.subscription && !own;
  // a subscription that isn't the team's own and isn't Lovtac's: nothing (no ids adopted either)
  if (!own && !ours(e, prices)) return null;
  let next: Plan | null = null;

  switch (e.type) {
    case "checkout.session.completed": {
      if (o.mode !== "subscription") return null;
      const paid = o.payment_status === "paid" || o.payment_status === "no_payment_required";
      next = paid ? { status: "premium", ends: null } : null;
      break;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated": {
      const status = str(o.status);
      if (status === "active" || status === "trialing") {
        const until = num(o.cancel_at) ?? (o.cancel_at_period_end === true ? num(o.current_period_end) ?? num(get(o, "items", "data", 0, "current_period_end")) : null);
        next = until !== null ? { status: "cancelled", ends: dateOf(until) } : { status: "premium", ends: null };
      } else if (other) {
        return null; // an old subscription that isn't running: not the team's any more
      } else if (status === "past_due" || status === "unpaid") {
        next = pastDue;
      } else if (status === "canceled" || status === "incomplete_expired" || status === "paused") {
        next = { status: "basic", ends: null };
      } else {
        next = null; // incomplete: the first payment isn't done yet
      }
      break;
    }
    case "customer.subscription.deleted":
      if (other) return null;
      next = { status: "basic", ends: null };
      break;
    case "invoice.payment_failed":
      if (!own) return null;
      next = plan.status === "premium" || plan.status === "cancelled" || plan.status === "past_due" ? pastDue : null;
      break;
    case "invoice.paid":
      if (!own) return null;
      next = plan.status === "past_due" ? { status: "premium", ends: null } : null;
      break;
    default:
      return null;
  }
  // the operator's premium stays while it runs: a gift always, a trial unless Premium is paid for
  if (next && premiumOf(plan, today).premium && (plan.status === "gift" || (plan.status === "trial" && next.status !== "premium"))) next = null;
  return { ...base, plan: next };
}

/* ---------- the API ---------- */

const API = "https://api.stripe.com/v1/";

async function call(path: string, params: Record<string, string> | null, key: string, idempotencyKey?: string, method?: "DELETE"): Promise<Record<string, unknown>> {
  const res = await fetch(API + path, {
    method: method ?? (params ? "POST" : "GET"),
    headers: {
      authorization: `Bearer ${key}`,
      ...(params ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: params ? new URLSearchParams(params) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !body) throw new Error(`stripe ${path}: ${res.status} ${String(get(body, "error", "message") ?? "")}`);
  return body;
}

/** The subscription items a tier has: its price, and for Premium the metered AI overage price
    (when set up; a metered item has no quantity). */
function tierItems(cfg: StripeConfig, tier: Tier): { price: string; metered?: boolean }[] {
  if (tier === "premium_unlimited") return [{ price: cfg.priceUnlimited! }];
  return [{ price: cfg.priceId }, ...(cfg.priceOverage ? [{ price: cfg.priceOverage, metered: true }] : [])];
}

const list = (v: Record<string, unknown>) => (Array.isArray(v.data) ? (v.data as Record<string, unknown>[]) : []);

/** The team's Stripe customer, made once: the same idempotency key for the team, so two tabs
    (or two coaches) at once get the same customer, never two. */
export async function makeCustomer(cfg: StripeConfig, team: string): Promise<string> {
  const id = str((await call("customers", { "metadata[team]": team }, cfg.secretKey, `lovtac-customer-${team}`)).id);
  if (!id) throw new Error("stripe customer: no id");
  return id;
}

/** Subscription statuses that still bill or may still bill: a new Checkout would be a second one. */
export const LIVE_SUBSCRIPTION = ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"];

/** The customer's subscriptions that are still live (LIVE_SUBSCRIPTION), by id. */
export async function liveSubscriptions(cfg: StripeConfig, customer: string): Promise<string[]> {
  const r = await call(`subscriptions?customer=${encodeURIComponent(customer)}&status=all&limit=100`, null, cfg.secretKey);
  return list(r).filter(s => LIVE_SUBSCRIPTION.includes(String(s.status))).map(s => idOf(s.id)).filter((x): x is string => !!x);
}

/** Expire the customer's open Checkout Sessions, so only the newest one can be paid (two tabs
    can't end in two subscriptions). */
export async function expireOpenSessions(cfg: StripeConfig, customer: string): Promise<void> {
  const r = await call(`checkout/sessions?customer=${encodeURIComponent(customer)}&status=open&limit=100`, null, cfg.secretKey);
  for (const s of list(r)) {
    const id = idOf(s.id);
    if (id) await call(`checkout/sessions/${encodeURIComponent(id)}/expire`, {}, cfg.secretKey);
  }
}

/** A Checkout Session for the team's subscription in `tier` on its customer; its URL. The team
    (and the tier) go in client_reference_id and the metadata, so every later event finds it.
    Stripe Tax: automatic tax, a billing address, the club's VAT number, and the name and
    address saved on the customer. Prices are tax-inclusive (set on the prices in Stripe). */
export async function checkoutUrl(cfg: StripeConfig, o: { team: string; tier: Tier; customer: string; origin: string; locale: "sv" | "en" }): Promise<string> {
  if (o.tier === "premium_unlimited" && !cfg.priceUnlimited) throw new Error("stripe checkout: no unlimited price");
  const params: Record<string, string> = {
    mode: "subscription",
    client_reference_id: o.team,
    "metadata[team]": o.team,
    "metadata[tier]": o.tier,
    "subscription_data[metadata][team]": o.team,
    "subscription_data[metadata][tier]": o.tier,
    success_url: `${o.origin}/premium?klart=1`,
    cancel_url: `${o.origin}/premium`,
    locale: o.locale,
    customer: o.customer,
    "automatic_tax[enabled]": "true",
    billing_address_collection: "required",
    "tax_id_collection[enabled]": "true",
    "customer_update[address]": "auto",
    "customer_update[name]": "auto",
  };
  tierItems(cfg, o.tier).forEach((it, i) => {
    params[`line_items[${i}][price]`] = it.price;
    if (!it.metered) params[`line_items[${i}][quantity]`] = "1";
  });
  const url = str((await call("checkout/sessions", params, cfg.secretKey)).url);
  if (!url) throw new Error("stripe checkout: no url");
  return url;
}

/** A Billing Portal session (cancel, card, receipts) for the team's customer; its URL. */
export async function portalUrl(cfg: StripeConfig, o: { customer: string; origin: string; locale: "sv" | "en"; back?: string }): Promise<string> {
  const url = str((await call("billing_portal/sessions", { customer: o.customer, return_url: `${o.origin}${o.back ?? "/premium"}`, locale: o.locale }, cfg.secretKey)).url);
  if (!url) throw new Error("stripe portal: no url");
  return url;
}

/** Move the team's running subscription to `tier`: the base item's price changes (prorated),
    automatic tax stays on, and Premium's metered AI item is added if it is missing. The
    metered item is never removed: usage already reported this period is then billed on the
    next invoice as usual, and Obegränsad reports none (billing.ts), so it stays at 0 kr.
    Stripe then sends customer.subscription.updated, which sets the tier (the webhook). */
export async function switchTier(cfg: StripeConfig, subscription: string, tier: Tier): Promise<void> {
  if (tier === "premium_unlimited" && !cfg.priceUnlimited) throw new Error("stripe switch: no unlimited price");
  const sub = await call(`subscriptions/${encodeURIComponent(subscription)}`, null, cfg.secretKey);
  const raw = get(sub, "items", "data");
  const items = (Array.isArray(raw) ? raw : []).map(it => ({ id: idOf(it), price: idOf(get(it, "price")) }));
  const base = items.find(it => it.price === cfg.priceId || it.price === cfg.priceUnlimited);
  if (!base?.id) throw new Error("stripe switch: no base item");
  const metered = items.find(it => cfg.priceOverage && it.price === cfg.priceOverage);
  const params: Record<string, string> = {
    proration_behavior: "create_prorations",
    "automatic_tax[enabled]": "true",
    "metadata[tier]": tier,
    "items[0][id]": base.id,
    "items[0][price]": tier === "premium_unlimited" ? cfg.priceUnlimited! : cfg.priceId,
  };
  if (tier === "premium" && !metered && cfg.priceOverage) {
    params["items[1][price]"] = cfg.priceOverage;
  }
  await call(`subscriptions/${encodeURIComponent(subscription)}`, params, cfg.secretKey);
}

/** One meter event: `value` AI proposals for the customer, once per `identifier` (Stripe
    drops a second event with the same identifier). */
export async function meterEvent(cfg: StripeConfig, o: { customer: string; value: number; identifier: string }): Promise<void> {
  await call("billing/meter_events", {
    event_name: cfg.meterEvent,
    "payload[stripe_customer_id]": o.customer,
    "payload[value]": String(o.value),
    identifier: o.identifier,
  }, cfg.secretKey);
}

/* ---------- clubs (#60): one customer and one subscription per club ---------- */

/** The club an event names: our metadata.club (the Checkout Session, the subscription, or an
    invoice's subscription details), and its customer and subscription. */
export function clubRefs(e: StripeEvent): { club: string | null; customer: string | null; subscription: string | null } {
  const o = e.data.object;
  const club = str(get(o, "metadata", "club")) ?? str(get(o, "subscription_details", "metadata", "club"))
    ?? str(get(o, "parent", "subscription_details", "metadata", "club"));
  const refs = eventRefs(e);
  return { club, customer: refs.customer, subscription: refs.subscription };
}

/** The licences a club subscription holds per tier (its items' quantities on our two prices). */
export function quantitiesOf(o: Record<string, unknown>, prices: TierPrices): Quantities {
  const items = get(o, "items", "data");
  const q: Quantities = { premium: 0, premium_unlimited: 0 };
  for (const it of Array.isArray(items) ? items : []) {
    const price = idOf(get(it, "price")), n = num(get(it, "quantity")) ?? 0;
    if (price && price === prices.premium) q.premium += Math.max(0, Math.floor(n));
    else if (price && price === prices.unlimited) q.premium_unlimited += Math.max(0, Math.floor(n));
  }
  return q;
}

/** What `e` does to a club whose billing is `billing` (null: none yet), on `today`; null:
    nothing. The same rules as a team's (stripeChange) for the status, plus the licences per
    tier from a subscription's items and how it is paid (card, or invoice). Only Lovtac's own
    subscriptions count (our metadata.club, or one of our tier prices); an old subscription
    that isn't the club's own changes nothing unless it is a new running one; invoices count
    only for the club's own subscription. There is no operator status on a club. */
export function clubChange(e: StripeEvent, billing: ClubBilling | null, today: string, prices: TierPrices = tierPrices()): ClubStripeChange | null {
  const o = e.data.object;
  const refs = clubRefs(e);
  const sub = billing?.subscription ?? null;
  const own = !!sub && refs.subscription === sub;
  const other = !!sub && !!refs.subscription && !own;
  if (!own && !refs.club && !ours(e, prices)) return null;
  const plan = { status: normalStatus(billing?.status ?? "basic"), ends: billing?.ends ?? null };
  const pastDue: Plan = { status: "past_due", ends: plan.status === "past_due" && plan.ends ? plan.ends : addDays(today, GRACE_DAYS) };
  const subEvent = e.type.startsWith("customer.subscription.");
  const collection = !subEvent ? null : o.collection_method === "send_invoice" ? "invoice" as const : o.collection_method === "charge_automatically" ? "card" as const : null;
  const base = { customer: refs.customer, subscription: refs.subscription, eventAt: e.created, eventId: e.id, reason: e.type, collection };
  let next: Plan | null = null;
  switch (e.type) {
    case "checkout.session.completed": {
      if (o.mode !== "subscription") return null;
      const paid = o.payment_status === "paid" || o.payment_status === "no_payment_required";
      next = paid ? { status: "premium", ends: null } : null;
      // the quantities are fetched from the subscription by the webhook (clubSubscriptionNow)
      return { ...base, plan: next, qty: null, paid: o.payment_status === "paid" };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated": {
      const status = str(o.status);
      if (status === "active" || status === "trialing") {
        const until = num(o.cancel_at) ?? (o.cancel_at_period_end === true ? num(o.current_period_end) ?? num(get(o, "items", "data", 0, "current_period_end")) : null);
        next = until !== null ? { status: "cancelled", ends: dateOf(until) } : { status: "premium", ends: null };
      } else if (other) {
        return null; // an old subscription that isn't running: not the club's any more
      } else if (status === "past_due" || status === "unpaid") {
        next = pastDue;
      } else if (status === "canceled" || status === "incomplete_expired" || status === "paused") {
        next = { status: "basic", ends: null };
      } else {
        next = null; // incomplete: the first payment isn't done yet
      }
      break;
    }
    case "customer.subscription.deleted":
      if (other) return null;
      next = { status: "basic", ends: null };
      break;
    case "invoice.payment_failed":
      if (!own) return null;
      next = plan.status === "premium" || plan.status === "cancelled" || plan.status === "past_due" ? pastDue : null;
      break;
    case "invoice.paid":
      if (!own) return null;
      next = plan.status === "past_due" ? { status: "premium", ends: null } : null;
      return { ...base, plan: next, qty: null, paid: true };
    default:
      return null;
  }
  // the licences of the subscription this event is about (a deleted one keeps them: they
  // give nothing while the club's billing doesn't run, and come back if it is renewed)
  const qty = subEvent && e.type !== "customer.subscription.deleted" ? quantitiesOf(o, prices) : null;
  return { ...base, plan: next, qty };
}

/** A club subscription as Stripe has it now: its licences per tier and how it is paid (a
    completed Checkout carries no items, so the webhook asks). */
export async function clubSubscriptionNow(cfg: StripeConfig, subscription: string, prices: TierPrices = tierPrices()): Promise<{ qty: Quantities; collection: "card" | "invoice" | null }> {
  const o = await call(`subscriptions/${encodeURIComponent(subscription)}`, null, cfg.secretKey);
  if (!idOf(o.id)) throw new Error("stripe club subscription: not found");
  const collection = o.collection_method === "send_invoice" ? "invoice" as const : o.collection_method === "charge_automatically" ? "card" as const : null;
  return { qty: quantitiesOf(o, prices), collection };
}

/** The subscription items for `qty` licences: each tier's price with its quantity, and
    Premium's metered AI item when the club has Premium licences (no quantity). */
function clubItems(cfg: StripeConfig, qty: Quantities): { price: string; quantity?: number }[] {
  const out: { price: string; quantity?: number }[] = [];
  if (qty.premium > 0) out.push({ price: cfg.priceId, quantity: qty.premium });
  if (qty.premium_unlimited > 0) out.push({ price: cfg.priceUnlimited!, quantity: qty.premium_unlimited });
  if (qty.premium > 0 && cfg.priceOverage) out.push({ price: cfg.priceOverage });
  return out;
}

/** The club's Stripe customer, made once (the same idempotency key for the club). */
export async function makeClubCustomer(cfg: StripeConfig, club: string, name: string): Promise<string> {
  const id = str((await call("customers", { "metadata[club]": club, name }, cfg.secretKey, `lovtac-club-customer-${club}`)).id);
  if (!id) throw new Error("stripe club customer: no id");
  return id;
}

/** A Checkout Session (card) for the club's subscription with `qty` licences; its URL. The
    club goes in the metadata of the session and of the subscription. Stripe Tax as a team's. */
export async function clubCheckoutUrl(cfg: StripeConfig, o: { club: string; qty: Quantities; customer: string; origin: string; locale: "sv" | "en" }): Promise<string> {
  if (o.qty.premium_unlimited > 0 && !cfg.priceUnlimited) throw new Error("stripe club checkout: no unlimited price");
  const params: Record<string, string> = {
    mode: "subscription",
    "metadata[club]": o.club,
    "subscription_data[metadata][club]": o.club,
    success_url: `${o.origin}/klubb?klart=1`,
    cancel_url: `${o.origin}/klubb`,
    locale: o.locale,
    customer: o.customer,
    "automatic_tax[enabled]": "true",
    billing_address_collection: "required",
    "tax_id_collection[enabled]": "true",
    "customer_update[address]": "auto",
    "customer_update[name]": "auto",
  };
  clubItems(cfg, o.qty).forEach((it, i) => {
    params[`line_items[${i}][price]`] = it.price;
    if (it.quantity) params[`line_items[${i}][quantity]`] = String(it.quantity);
  });
  const url = str((await call("checkout/sessions", params, cfg.secretKey)).url);
  if (!url) throw new Error("stripe club checkout: no url");
  return url;
}

export type InvoiceDetails = { name: string; email: string; line1: string; postal: string; city: string; country: string; vat: string | null };

/** Payment by invoice: the club's billing details on its customer (name, the address
    invoices go to, the postal address, the VAT number as a tax id: eu_vat, Norway's no_vat), then the
    subscription with collection_method=send_invoice, 30 days to pay, automatic tax. Stripe
    mails each invoice; the subscription is active at once (the webhook gives the licences).
    One idempotency key per club and Stockholm day: two admins buying at once (or a double
    submit) make one subscription; a second purchase that day with other numbers is refused. */
export async function clubInvoiceSubscription(cfg: StripeConfig, o: { club: string; customer: string; qty: Quantities; details: InvoiceDetails; locale: "sv" | "en" }): Promise<string> {
  if (o.qty.premium_unlimited > 0 && !cfg.priceUnlimited) throw new Error("stripe club invoice: no unlimited price");
  const d = o.details;
  const customer = `customers/${encodeURIComponent(o.customer)}`;
  await call(customer, {
    name: d.name, email: d.email,
    "address[line1]": d.line1, "address[postal_code]": d.postal, "address[city]": d.city, "address[country]": d.country,
    "preferred_locales[0]": o.locale,
  }, cfg.secretKey);
  if (d.vat) {
    // Norway isn't in the EU: Stripe's no_vat is the number without "NO" (123456789MVA)
    const tax = d.vat.startsWith("NO") ? { type: "no_vat", value: d.vat.slice(2) } : { type: "eu_vat", value: d.vat };
    const ids = list(await call(`${customer}/tax_ids?limit=100`, null, cfg.secretKey));
    if (!ids.some(x => str(x.value)?.replace(/\s/g, "").toUpperCase() === tax.value)) {
      await call(`${customer}/tax_ids`, tax, cfg.secretKey);
    }
  }
  const params: Record<string, string> = {
    customer: o.customer,
    collection_method: "send_invoice",
    days_until_due: "30",
    "automatic_tax[enabled]": "true",
    "metadata[club]": o.club,
  };
  clubItems(cfg, o.qty).forEach((it, i) => {
    params[`items[${i}][price]`] = it.price;
    if (it.quantity) params[`items[${i}][quantity]`] = String(it.quantity);
  });
  const id = str((await call("subscriptions", params, cfg.secretKey, `lovtac-club-sub-${o.club}-${todayIn()}`)).id);
  if (!id) throw new Error("stripe club invoice: no subscription");
  return id;
}

/** Change the licences on the club's running subscription to `qty` (prorated): an item's
    quantity changes, a tier that goes to 0 is removed, a new tier is added, and Premium's
    metered item is added when missing (never removed, as switchTier). At least one licence.
    Stripe then sends customer.subscription.updated, which stores the quantities. */
export async function setClubQuantities(cfg: StripeConfig, subscription: string, qty: Quantities): Promise<void> {
  if (qty.premium + qty.premium_unlimited < 1) throw new Error("stripe club quantities: none");
  if (qty.premium_unlimited > 0 && !cfg.priceUnlimited) throw new Error("stripe club quantities: no unlimited price");
  const path = `subscriptions/${encodeURIComponent(subscription)}`;
  const raw = get(await call(path, null, cfg.secretKey), "items", "data");
  const items = (Array.isArray(raw) ? raw : []).map(it => ({ id: idOf(it), price: idOf(get(it, "price")) }));
  const params: Record<string, string> = { proration_behavior: "create_prorations", "automatic_tax[enabled]": "true" };
  let i = 0;
  const set = (price: string | null, n: number) => {
    if (!price) return;
    const it = items.find(x => x.price === price);
    if (it?.id && n > 0) { params[`items[${i}][id]`] = it.id; params[`items[${i}][quantity]`] = String(n); i++; }
    else if (it?.id) { params[`items[${i}][id]`] = it.id; params[`items[${i}][deleted]`] = "true"; i++; }
    else if (n > 0) { params[`items[${i}][price]`] = price; params[`items[${i}][quantity]`] = String(n); i++; }
  };
  set(cfg.priceId, qty.premium);
  set(cfg.priceUnlimited, qty.premium_unlimited);
  if (qty.premium > 0 && cfg.priceOverage && !items.some(x => x.price === cfg.priceOverage)) params[`items[${i}][price]`] = cfg.priceOverage;
  await call(path, params, cfg.secretKey);
}

/** End a team's own subscription now, with a proration credit for the unused time (invoiced
    at once, so the credit lands on its customer): the team got a club licence instead. */
export async function cancelWithCredit(cfg: StripeConfig, subscription: string): Promise<void> {
  await call(`subscriptions/${encodeURIComponent(subscription)}?prorate=true&invoice_now=true`, null, cfg.secretKey, undefined, "DELETE");
}
