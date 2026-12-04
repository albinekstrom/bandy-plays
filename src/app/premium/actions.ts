"use server";
/* /premium's buttons, for a coach (admin) of the team only, checked here:
   - choose(tier): decided from the stored row, never from whether premium still runs. A team
     with a Stripe subscription in premium, cancelled or past_due (also after the grace) goes
     to the Billing Portal, or, running Premium in the other tier, has the subscription
     switched (prorated; the webhook then sets the tier). Otherwise: the team's customer (made
     once, idempotently, and stored), and only if Stripe lists no live subscription for it, a
     new Checkout Session; the customer's older open sessions are expired first, so two tabs
     can't both be paid. A live subscription found there: the portal.
   - manage(): the Billing Portal for the team's customer (card, receipts, cancel).
   Each redirects to Stripe or answers with a message. */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { currentAdmin } from "@/lib/auth";
import { plans } from "@/lib/plans";
import { isTier, normalStatus, premiumOf, todayIn, withClub, DEFAULT_PLAN, STRIPE_STATUSES } from "@/lib/access";
import { clubs } from "@/lib/clubs";
import { checkoutUrl, expireOpenSessions, liveSubscriptions, makeCustomer, portalUrl, stripeConfig, switchTier } from "@/lib/stripe";
import { mailUrl } from "@/lib/siteUrl";
import { getT, locale } from "@/lib/i18n/server";

/** Where Stripe sends the coach back: the same fixed origin as links in mail (SITE_URL, else
    https://lovtac.se; the request's origin only in next dev), never the Host header. */
async function origin() {
  const url = await mailUrl("/");
  return url ? url.replace(/\/$/, "") : null;
}

export async function choose(tier: string): Promise<string | null> {
  const t = await getT();
  const me = await currentAdmin();
  if (!me) return t.premium.onlyCoach;
  const cfg = stripeConfig();
  if (!cfg || !isTier(tier) || (tier === "premium_unlimited" && !cfg.priceUnlimited)) return t.premium.notSetUp;
  const row = await plans().get(me.team);
  const today = todayIn();
  const now = withClub(premiumOf(row ?? DEFAULT_PLAN, today), await clubs().licenceOf(me.team), today);
  if (now.premium && now.status === "gift" && !now.ends) return null; // premium for good: nothing to buy
  if (now.source === "club") return t.premium.clubPays; // the club pays (#60): never a second payment
  const base = await origin();
  if (!base) return t.premium.failed;
  const loc = await locale();
  // the stored row decides: a team with a Stripe subscription Stripe still bills never gets a second one
  const subscribed = !!row?.stripe.subscription && !!row.stripe.customer && STRIPE_STATUSES.includes(normalStatus(row.status));
  let url: string;
  try {
    if (subscribed) {
      if (now.premium && now.status === "premium" && now.tier !== tier) {
        await switchTier(cfg, row!.stripe.subscription!, tier);
        revalidatePath("/premium");
        return t.premium.switched;
      }
      url = await portalUrl(cfg, { customer: row!.stripe.customer!, origin: base, locale: loc });
    } else {
      let customer = row?.stripe.customer ?? null;
      if (!customer) {
        customer = await makeCustomer(cfg, me.team);
        await plans().linkCustomer(me.team, customer);
      }
      if ((await liveSubscriptions(cfg, customer)).length) {
        url = await portalUrl(cfg, { customer, origin: base, locale: loc }); // one the webhook hasn't told us of yet
      } else {
        await expireOpenSessions(cfg, customer);
        url = await checkoutUrl(cfg, { team: me.team, tier, customer, origin: base, locale: loc });
      }
    }
  } catch (e) {
    console.error("premium: stripe", e);
    return t.premium.failed;
  }
  redirect(url);
}

export async function manage(): Promise<string | null> {
  const t = await getT();
  const me = await currentAdmin();
  if (!me) return t.premium.onlyCoach;
  const cfg = stripeConfig();
  if (!cfg) return t.premium.notSetUp;
  const customer = (await plans().get(me.team))?.stripe.customer;
  const base = await origin();
  if (!customer || !base) return t.premium.failed;
  let url: string;
  try {
    url = await portalUrl(cfg, { customer, origin: base, locale: await locale() });
  } catch (e) {
    console.error("premium: stripe portal", e);
    return t.premium.failed;
  }
  redirect(url);
}
