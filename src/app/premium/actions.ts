"use server";
/* /premium's buttons, for a coach (admin) of the team only, checked here:
   - choose(tier): no running subscription: a Stripe Checkout Session for that tier; a running
     one in the other tier: the subscription is switched (prorated) and the webhook then sets
     the team's tier; the same tier, or a cancelled / overdue one: the Billing Portal.
   - manage(): the Billing Portal for the team's customer (card, receipts, cancel).
   Each redirects to Stripe or answers with a message. */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { currentAdmin } from "@/lib/auth";
import { plans } from "@/lib/plans";
import { isTier, premiumOf, todayIn, DEFAULT_PLAN, STRIPE_STATUSES } from "@/lib/access";
import { checkoutUrl, portalUrl, stripeConfig, switchTier } from "@/lib/stripe";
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
  const now = premiumOf(row ?? DEFAULT_PLAN, todayIn());
  const base = await origin();
  if (!base) return t.premium.failed;
  const paying = now.premium && STRIPE_STATUSES.includes(now.status) && !!row?.stripe.customer;
  if (now.premium && now.status === "gift" && !now.ends) return null; // premium for good: nothing to buy
  let url: string;
  try {
    if (paying && now.status === "premium" && now.tier !== tier && row?.stripe.subscription) {
      // never a second subscription: the running one changes tier
      await switchTier(cfg, row.stripe.subscription, tier);
      revalidatePath("/premium");
      return t.premium.switched;
    }
    url = paying
      ? await portalUrl(cfg, { customer: row!.stripe.customer!, origin: base, locale: await locale() })
      : await checkoutUrl(cfg, { team: me.team, tier, customer: row?.stripe.customer ?? null, origin: base, locale: await locale() });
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
