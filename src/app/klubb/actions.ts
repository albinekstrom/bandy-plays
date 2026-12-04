"use server";
/* /klubb's buttons, for an admin of the club of the team he works in (clubAdminOf), checked
   here on every call: a server action can be called from anywhere. A team, request or admin
   of another club is refused like a missing one. Every change goes to platform_log.
   - Licences: give (a free one of the tier, only while the club's subscription runs; a team
     that pays for itself has its open Checkout Sessions expired and every live subscription
     on its customer ended with a proration credit, or the licence is taken back), remove, move.
   - The club's subscription: buy (card through Checkout, or invoice: send_invoice, 30 days, at
     most FIRST_INVOICE_CAP per tier until the club has paid once), change the numbers
     (prorated; never below the licences in use; the same cap on an unpaid invoice
     subscription), the Billing Portal.
   - Requests to become club admin: approve, deny. Admins: add another coach of the club,
     remove (never the last), hand over.
   Also the coaches' request from Inställningar (askClubAdmin). */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { currentUser } from "@/lib/auth";
import { usersReady } from "@/lib/users";
import { plans } from "@/lib/plans";
import { clubs, billingRuns, FIRST_INVOICE_CAP, MAX_LICENCES, type ClubBilling, type Quantities } from "@/lib/clubs";
import { addClubAdmin, clubAdminOf, decideRequest, requestClubAdmin, type ClubAdminMe } from "@/lib/clubadmin";
import { isTier, normalStatus, STRIPE_STATUSES, type Tier } from "@/lib/access";
import {
  cancelWithCredit, clubCheckoutUrl, clubInvoiceSubscription, expireOpenSessions, liveSubscriptions, makeClubCustomer, portalUrl,
  setClubQuantities, stripeConfig, type InvoiceDetails,
} from "@/lib/stripe";
import { clientKey } from "@/lib/ratelimit";
import { logSafely, type LogEvent } from "@/lib/platformlog";
import { clubMails } from "@/lib/mail";
import { mailUrl } from "@/lib/siteUrl";
import { shownAs } from "@/lib/clubLogin";
import { getT, locale } from "@/lib/i18n/server";
import type { Dict } from "@/lib/i18n/sv";

export type ClubResult = { ok: boolean; msg: string } | null;
const PAGE = "/klubb";
const no = (msg: string): ClubResult => ({ ok: false, msg });
const yes = (msg: string): ClubResult => { revalidatePath(PAGE); return { ok: true, msg }; };
const field = (form: FormData, k: string) => String(form.get(k) ?? "").trim();

async function admin(): Promise<ClubAdminMe | null> { return clubAdminOf(await currentUser()); }
async function log(a: ClubAdminMe, event: LogEvent, detail: Record<string, unknown>) {
  await logSafely({ event, name: a.me.name, ipHash: await clientKey(), detail: { club: a.club, ...detail } });
}
async function origin() {
  const url = await mailUrl("/");
  return url ? url.replace(/\/$/, "") : null;
}
/** One of the club's teams, or null (another club's, or none). */
async function clubTeam(a: ClubAdminMe, id: string) {
  const t = id ? await (await usersReady()).team(id) : null;
  return t && t.clubId === a.club ? t : null;
}
/** What a team pays for itself and must end before it gets a club licence: every live
    subscription on its customer (whatever its stored status says: a gift can sit on top of
    a running one), or, without a customer, its stored subscription if Stripe still bills it.
    null: that can't be read now (no Stripe, or Stripe failed). */
async function ownSubscriptions(team: string): Promise<{ customer: string | null; subs: string[] } | null> {
  const row = await plans().get(team);
  const customer = row?.stripe.customer ?? null;
  const stored = row?.stripe.subscription && STRIPE_STATUSES.includes(normalStatus(row.status)) ? row.stripe.subscription : null;
  if (!customer && !stored) return { customer: null, subs: [] };
  const cfg = stripeConfig();
  if (!cfg) return null;
  if (!customer) return { customer, subs: [stored!] };
  try { return { customer, subs: await liveSubscriptions(cfg, customer) }; }
  catch (e) { console.error("club licence: could not list the team's subscriptions", customer, e); return null; }
}

/** After a licence went to the team: its open Checkout Sessions expire (no subscription can
    start behind the licence) and each of `subs` ends with a proration credit. */
async function endOwn(own: { customer: string | null; subs: string[] }): Promise<{ ended: string[]; failed: boolean }> {
  const cfg = stripeConfig();
  if (!own.customer && !own.subs.length) return { ended: [], failed: false };
  if (!cfg) return { ended: [], failed: true };
  let failed = false;
  if (own.customer) {
    try { await expireOpenSessions(cfg, own.customer); }
    catch (e) { console.error("club licence: could not expire the team's checkouts", own.customer, e); failed = true; }
  }
  const ended: string[] = [];
  for (const sub of own.subs) {
    try { await cancelWithCredit(cfg, sub); ended.push(sub); }
    catch (e) { console.error("club licence: could not end the team's own subscription", sub, e); failed = true; }
  }
  return { ended, failed };
}

/** The message after a takeover: nothing to end, all ended, or not all (a licence stays only
    once something was ended: giving it again ends the rest). */
async function afterTakeover(a: ClubAdminMe, t: Dict, undo: () => Promise<unknown>, done: string, own: { customer: string | null; subs: string[] }, detail: Record<string, unknown>): Promise<ClubResult> {
  const r = await endOwn(own);
  if (r.failed && !r.ended.length) {
    await undo();
    return no(t.club.ownCancelFailed);
  }
  await log(a, "club-licence", { ...detail, ...(r.ended.length ? { ended: r.ended } : {}), ...(r.failed ? { endFailed: true } : {}) });
  if (r.failed) { revalidatePath(PAGE); return { ok: false, msg: t.club.ownCancelPartial }; }
  return yes(r.ended.length ? t.club.ownCancelled : done);
}

const running = async (club: string) => billingRuns(await clubs().billing(club));

export async function giveLicence(_prev: ClubResult, form: FormData): Promise<ClubResult> {
  const t = await getT();
  const a = await admin();
  if (!a) return no(t.club.onlyAdmin);
  const team = await clubTeam(a, field(form, "team"));
  const tier = field(form, "tier");
  if (!team || !isTier(tier)) return no(t.club.onlyAdmin);
  // nothing of the team's own is touched unless the club's subscription runs (the store checks again)
  if (!(await running(a.club))) return no(t.club.notRunning);
  const own = await ownSubscriptions(team.id);
  if (!own) return no(t.club.ownCancelFailed);
  const r = await clubs().assign(a.club, team.id, tier, a.me.name, own.subs.join(",") || null);
  if (r === "full") return no(t.club.licenceFull);
  if (r === "not-running") return no(t.club.notRunning);
  if (r !== "ok") return no(t.club.onlyAdmin);
  return afterTakeover(a, t, () => clubs().unassign(a.club, team.id), t.club.licenceGiven, own, { do: "give", team: team.id, tier });
}

export async function removeLicence(_prev: ClubResult, form: FormData): Promise<ClubResult> {
  const t = await getT();
  const a = await admin();
  if (!a) return no(t.club.onlyAdmin);
  const team = await clubTeam(a, field(form, "team"));
  if (!team || !(await clubs().unassign(a.club, team.id))) return no(t.club.onlyAdmin);
  await log(a, "club-licence", { do: "remove", team: team.id });
  return yes(t.club.licenceRemoved);
}

export async function moveLicence(_prev: ClubResult, form: FormData): Promise<ClubResult> {
  const t = await getT();
  const a = await admin();
  if (!a) return no(t.club.onlyAdmin);
  const [from, to] = await Promise.all([clubTeam(a, field(form, "team")), clubTeam(a, field(form, "to"))]);
  if (!from || !to || from.id === to.id) return no(t.club.onlyAdmin);
  if (!(await running(a.club))) return no(t.club.notRunning);
  const own = await ownSubscriptions(to.id);
  if (!own) return no(t.club.ownCancelFailed);
  const r = await clubs().move(a.club, from.id, to.id, a.me.name, own.subs.join(",") || null);
  if (r === "taken") return no(t.club.licenceTaken);
  if (r === "not-running") return no(t.club.notRunning);
  if (r !== "ok") return no(t.club.onlyAdmin);
  // if nothing could be ended, the licence goes back where it was
  return afterTakeover(a, t, () => clubs().move(a.club, to.id, from.id, a.me.name, null), t.club.licenceMoved, own, { do: "move", team: from.id, to: to.id });
}

/** Licences an unpaid invoice subscription may hold per tier (null: no cap). */
const invoiceCap = (b: ClubBilling | null, invoice: boolean) => (invoice && !b?.paidAt ? FIRST_INVOICE_CAP : null);
const overCap = (qty: Quantities, cap: number | null) => cap !== null && (qty.premium > cap || qty.premium_unlimited > cap);

/** The numbers on the form, or null if one isn't a whole number 0-MAX_LICENCES. */
function quantities(form: FormData): Quantities | null {
  const n = (k: string) => {
    const s = field(form, k) || "0";
    const v = Number(s);
    return /^\d{1,3}$/.test(s) && v <= MAX_LICENCES ? v : null;
  };
  const p = n("premium"), u = n("unlimited");
  return p === null || u === null ? null : { premium: p, premium_unlimited: u };
}

export async function setQuantities(_prev: ClubResult, form: FormData): Promise<ClubResult> {
  const t = await getT();
  const a = await admin();
  if (!a) return no(t.club.onlyAdmin);
  const qty = quantities(form);
  if (!qty) return no(t.club.qtyInvalid);
  if (qty.premium + qty.premium_unlimited < 1) return no(t.club.qtyNone);
  const cfg = stripeConfig();
  if (!cfg || (qty.premium_unlimited > 0 && !cfg.priceUnlimited)) return no(t.premium.notSetUp);
  const b = await clubs().billing(a.club);
  if (!b?.subscription || !STRIPE_STATUSES.includes(normalStatus(b.status))) return no(t.club.failed);
  const cap = invoiceCap(b, b.collection === "invoice");
  if (overCap(qty, cap)) return no(t.club.invoiceCap(cap!));
  // never below what is in use (Stripe lowering it elsewhere drops the newest: clubs.ts)
  const inUse = await clubs().licences(a.club);
  const used = (tier: Tier) => inUse.filter(x => x.tier === tier).length;
  if (qty.premium < used("premium") || qty.premium_unlimited < used("premium_unlimited")) return no(t.club.qtyBelowUsed);
  try { await setClubQuantities(cfg, b.subscription, qty); }
  catch (e) { console.error("club quantities: stripe", e); return no(t.club.failed); }
  await log(a, "club-quantity", { qty });
  return yes(t.club.qtySaved);
}

/** The invoice details on the form, or a message. */
function invoiceDetails(form: FormData, t: Dict): InvoiceDetails | string {
  const d = {
    name: field(form, "org").slice(0, 120), email: field(form, "email").toLowerCase().slice(0, 254),
    line1: field(form, "line1").slice(0, 120), postal: field(form, "postal").slice(0, 20), city: field(form, "city").slice(0, 80),
    country: field(form, "country").toUpperCase(), vat: field(form, "vat").replace(/[\s.-]/g, "").toUpperCase() || null,
  };
  if (!d.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email) || !d.line1 || !d.postal || !d.city || !/^[A-Z]{2}$/.test(d.country)) return t.club.invoiceMissing;
  if (d.vat && !/^[A-Z]{2}[0-9A-Z]{2,13}$/.test(d.vat)) return t.club.vatInvalid;
  return d;
}

export async function buyLicences(_prev: ClubResult, form: FormData): Promise<ClubResult> {
  const t = await getT();
  const a = await admin();
  if (!a) return no(t.club.onlyAdmin);
  const qty = quantities(form);
  if (!qty) return no(t.club.qtyInvalid);
  if (qty.premium + qty.premium_unlimited < 1) return no(t.club.qtyNone);
  const cfg = stripeConfig();
  if (!cfg || (qty.premium_unlimited > 0 && !cfg.priceUnlimited)) return no(t.premium.notSetUp);
  const invoice = field(form, "pay") === "invoice";
  const details = invoice ? invoiceDetails(form, t) : null;
  if (typeof details === "string") return no(details);
  const C = clubs();
  const b = await C.billing(a.club);
  // the stored row decides first: a club with a subscription Stripe still bills never gets a second
  if (b?.subscription && STRIPE_STATUSES.includes(normalStatus(b.status))) return no(t.club.hasSubscription);
  const cap = invoiceCap(b, invoice);
  if (overCap(qty, cap)) return no(t.club.invoiceCap(cap!));
  const base = await origin();
  if (!base) return no(t.club.failed);
  const loc = await locale();
  let url: string;
  try {
    let customer = b?.customer ?? null;
    if (!customer) {
      customer = await makeClubCustomer(cfg, a.club, a.clubName);
      await C.linkCustomer(a.club, customer);
    }
    if ((await liveSubscriptions(cfg, customer)).length) return no(t.club.hasSubscription); // one the webhook hasn't told us of yet
    if (details) {
      await clubInvoiceSubscription(cfg, { club: a.club, customer, qty, details, locale: loc });
      await log(a, "club-checkout", { pay: "invoice", qty });
      return yes(t.club.invoiceStarted(details.email));
    }
    await expireOpenSessions(cfg, customer);
    url = await clubCheckoutUrl(cfg, { club: a.club, qty, customer, origin: base, locale: loc });
  } catch (e) {
    console.error("club buy: stripe", e);
    const msg = String((e as Error)?.message);
    // the day's idempotency key was used with other numbers: a subscription was (being) made today
    if (/idempotent|idempotency/i.test(msg)) return no(t.club.hasSubscription);
    return no(/tax_id|vat/i.test(msg) ? t.club.vatInvalid : t.club.failed);
  }
  await log(a, "club-checkout", { pay: "card", qty });
  redirect(url);
}

export async function openPortal(): Promise<ClubResult> {
  const t = await getT();
  const a = await admin();
  if (!a) return no(t.club.onlyAdmin);
  const cfg = stripeConfig();
  if (!cfg) return no(t.premium.notSetUp);
  const customer = (await clubs().billing(a.club))?.customer;
  const base = await origin();
  if (!customer || !base) return no(t.club.failed);
  let url: string;
  try { url = await portalUrl(cfg, { customer, origin: base, locale: await locale(), back: PAGE }); }
  catch (e) { console.error("club portal: stripe", e); return no(t.club.failed); }
  redirect(url);
}

export async function decideClubRequest(_prev: ClubResult, form: FormData): Promise<ClubResult> {
  const t = await getT();
  const a = await admin();
  if (!a) return no(t.club.onlyAdmin);
  const r = await decideRequest(field(form, "id"), field(form, "do") === "approve", { kind: "admin", who: a }, clubMails(t), await clientKey());
  return r === "ok" ? yes(t.club.decided) : no(t.club.onlyAdmin);
}

export async function removeClubAdmin(_prev: ClubResult, form: FormData): Promise<ClubResult> {
  const t = await getT();
  const a = await admin();
  if (!a) return no(t.club.onlyAdmin);
  const name = field(form, "name");
  const r = await clubs().removeAdmin(a.club, name);
  if (r === "last") return no(t.club.lastAdmin);
  if (r !== "ok") return no(t.club.onlyAdmin);
  await log(a, "club-admin-removed", { account: name });
  if (name === a.me.name) redirect("/konton");
  return yes(t.club.decided);
}

/* Another coach of the club becomes club admin too. */
export async function addAdmin(_prev: ClubResult, form: FormData): Promise<ClubResult> {
  const t = await getT();
  const a = await admin();
  if (!a) return no(t.club.onlyAdmin);
  return (await addClubAdmin(a, field(form, "name"), clubMails(t), await clientKey())) ? yes(t.club.adminAdded) : no(t.club.onlyAdmin);
}

/* My place goes to another coach of the club (so the last admin can leave). */
export async function handOver(_prev: ClubResult, form: FormData): Promise<ClubResult> {
  const t = await getT();
  const a = await admin();
  if (!a) return no(t.club.onlyAdmin);
  const to = field(form, "to");
  if (!to || to === a.me.name) return no(t.club.onlyAdmin);
  const r = await clubs().replaceAdmin(a.club, a.me.name, to, a.me.name);
  if (r !== "ok") return no(t.club.onlyAdmin);
  await log(a, "club-admin-replaced", { account: a.me.name, to });
  redirect("/konton");
}

/* Inställningar: a coach asks to become admin of his team's club. */
export async function askClubAdmin(_prev: ClubResult, form: FormData): Promise<ClubResult> {
  const t = await getT();
  const me = await currentUser();
  if (!me || me.role !== "admin") return no(t.club.onlyAdmin);
  const shown = await shownAs(await usersReady(), me.name);
  const input = { role: field(form, "role"), phone: field(form, "phone"), note: field(form, "note") };
  const r = await requestClubAdmin(me, input, await locale(), clubMails(t), await clientKey(), shown);
  revalidatePath("/konton");
  switch (r) {
    case "sent": return { ok: true, msg: t.club.sent };
    case "pending": return no(t.club.alreadyPending);
    case "noEmail": return no(t.club.needEmail);
    case "noClub": return no(t.club.noClub);
    case "tooMany": return no(t.club.tooMany);
    case "already": return { ok: true, msg: t.club.isAdmin };
    case "badRole": return no(t.club.badRole);
    case "badPhone": return no(t.club.badPhone);
    default: return no(t.club.onlyAdmin);
  }
}
