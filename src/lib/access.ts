/* A team's plan: Gratis for every team, for good, or Lovtac Premium (59 kr/month per team).
   Nothing is ever read-only for lack of payment: the free tier is the whole 2D board (steps,
   playback, variants, quiz, team link, comments, lineup, share links, editing). Premium adds,
   for all of the team's coaches and for whoever watches its plays (team link, /dela links):
   the 3D view, video export, presentation mode with the phone remote, and the analysis
   tools (passing lanes, space map, space ahead, pass suggestions). hasPremium() decides,
   everywhere; the editor gets the answer as a prop, the remote's API asks it itself.

   Statuses (stored in team_status, plans.ts), each with an optional last day (`ends`, a date
   in Europe/Stockholm, inclusive):
   - basic      Gratis: the default (a team without a row). No premium.
   - premium    Premium, paid through Stripe. Premium until Stripe says otherwise (`ends` unused).
   - cancelled  Premium – uppsagd: cancelled in Stripe, premium through the paid period (`ends`).
   - past_due   Förfallen betalning: a renewal failed; premium through `ends` = GRACE_DAYS from
                the day it failed, then Gratis (unless Stripe gets paid meanwhile).
   - gift       Fri premium: given by the operator, no payment; no date = for good.
   - trial      Provperiod premium: set by the operator, through `ends`; without a date: none.
   Two paid tiers (`tier`, stored with the status; both all of Premium, they differ only in the
   AI coach): premium (59 kr/month, AI_QUOTA_INCLUDED proposals a month, extra ones billed
   through a Stripe meter: billing.ts) and premium_unlimited (no charge per proposal). The
   operator's gift counts as unlimited, a trial as premium (no Stripe customer: never billed).
   Older rows (the first version of this table) are read as: free → gift, paid → gift (both
   through their date, or for good), due → past_due, ended → basic. They are never rewritten
   until someone changes the team's status.

   A club licence (clubs.ts, #60): a team that one of its club's running licences is assigned
   to has Premium in that licence's tier, paid on the club's invoice (withClub). The
   operator's running gift or trial still wins; otherwise the licence does, also over the
   team's own subscription (which is cancelled when the licence is given: /klubb). */
import "server-only";
import { plans } from "./plans";
import { clubs, type TeamLicence } from "./clubs";

export const STATUSES = ["basic", "premium", "cancelled", "past_due", "gift", "trial"] as const;
export type Status = (typeof STATUSES)[number];
export const isStatus = (v: unknown): v is Status => typeof v === "string" && (STATUSES as readonly string[]).includes(v);

/** What a stored status means now (older ids included); anything unknown is Gratis. */
export function normalStatus(v: string): Status {
  if (isStatus(v)) return v;
  switch (v) {
    case "free": case "paid": return "gift";
    case "due": return "past_due";
    default: return "basic"; // "ended", or anything unknown: never premium by mistake
  }
}

/** A team's status and its last day (YYYY-MM-DD, inclusive), or null. */
export type Plan = { status: Status; ends: string | null };

export const TIERS = ["premium", "premium_unlimited"] as const;
export type Tier = (typeof TIERS)[number];
export const isTier = (v: unknown): v is Tier => typeof v === "string" && (TIERS as readonly string[]).includes(v);

export const PRICE_SEK = 59;
/** Premium Obegränsad's monthly price as shown (the price itself is Stripe's): env PRICE_UNLIMITED_SEK. */
export const unlimitedPrice = (env: Record<string, string | undefined> = process.env) => {
  const n = Number(env.PRICE_UNLIMITED_SEK);
  return Number.isInteger(n) && n > 0 ? n : 149;
};
/** The price of one AI proposal beyond Premium's quota as shown (Stripe's metered price is the
    real one), kr incl. moms: env PRICE_AI_OVERAGE_SEK. */
export const aiOveragePrice = (env: Record<string, string | undefined> = process.env) => {
  const n = Number(env.PRICE_AI_OVERAGE_SEK);
  return env.PRICE_AI_OVERAGE_SEK?.trim() && Number.isFinite(n) && n > 0 ? n : 2;
};
/** AI proposals a month in Premium before each one is billed: env AI_QUOTA_INCLUDED. */
export const aiQuota = (env: Record<string, string | undefined> = process.env) => {
  const n = Number(env.AI_QUOTA_INCLUDED);
  return env.AI_QUOTA_INCLUDED?.trim() && Number.isInteger(n) && n >= 0 ? n : 30;
};
/** Premium kept after a failed renewal (Stripe past_due), from the day it failed. */
export const GRACE_DAYS = 7;
/** The last days of a trial (or a dated gift) in which its coaches are told. */
export const WARN_DAYS = 7;
/** Days the operator can add to a dated status. */
export const EXTEND_DAYS = [7, 14, 30] as const;
/** Statuses Stripe sets (the others are the operator's). */
export const STRIPE_STATUSES: readonly Status[] = ["premium", "cancelled", "past_due"];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar date "YYYY-MM-DD". */
export function isDate(v: unknown): v is string {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** The date in Stockholm at `now`, "YYYY-MM-DD". */
export const todayIn = (now: Date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

export function addDays(date: string, n: number) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Whole days from `a` to `b` (both dates). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400_000);

/** The plan of a team without a stored status. */
export const DEFAULT_PLAN: Plan = { status: "basic", ends: null };

/** What coaches are told on the play list: a failed payment (within the grace) or the last days of a trial. */
export type Notice = "pastDue" | "trial" | null;
export type Premium = Plan & {
  premium: boolean;
  /** Which premium, or null without it. */
  tier: Tier | null;
  /** Days from today to `ends` (0 = the last day; negative = past), or null without a date. */
  daysLeft: number | null;
  notice: Notice;
  /** Where Premium comes from: the team's own plan (unset), or its club's licence ("club":
      status and ends are still the team's own; `club` is the club's id). */
  source?: "club";
  club?: string;
};

/** Premium on `today` (todayIn()) for a stored status (older ids included) and tier. */
export function premiumOf(plan: { status: string; ends: string | null; tier?: string | null }, today: string): Premium {
  const status = normalStatus(plan.status);
  const ends = plan.ends && isDate(plan.ends) ? plan.ends : null;
  const daysLeft = ends ? daysBetween(today, ends) : null;
  const within = daysLeft !== null && daysLeft >= 0;
  let premium: boolean;
  switch (status) {
    case "premium": premium = true; break;
    case "gift": premium = ends === null || within; break;
    case "cancelled": case "past_due": case "trial": premium = within; break;
    default: premium = false;
  }
  const notice: Notice = !premium ? null
    : status === "past_due" ? "pastDue"
    : status === "trial" && daysLeft !== null && daysLeft < WARN_DAYS ? "trial"
    : null;
  const tier: Tier | null = !premium ? null
    : status === "gift" ? "premium_unlimited"
    : status === "trial" ? "premium"
    : plan.tier === "premium_unlimited" ? "premium_unlimited" : "premium";
  return { status, ends, premium, tier, daysLeft, notice };
}

/** What the operator can do on a team's page (/platform/lag/[id]). */
export const STATUS_ACTIONS = ["extend", "trial", "gift", "basic"] as const;
export type StatusAction = (typeof STATUS_ACTIONS)[number];

/** Why a status action was refused: input that doesn't fit, an end date before today, or
    "extend" on a status without an end date. */
export type StatusProblem = "invalid" | "past" | "noEnd";
export type NextPlan = { ok: true; plan: Plan } | { ok: false; problem: StatusProblem };

/** The plan after the operator's `action` on `current` (today: todayIn()).
    extend: `days` more from the current last day if that is still ahead, else from today; Gratis
    (or a premium that has run out) becomes a trial; a status without an end date has nothing to
    extend. trial: a trial through a date. gift: premium without payment, through a date or (no
    date) for good. basic: back to Gratis (a Stripe subscription is not touched: that is done in
    Stripe). A date set by hand is today or later. */
export function nextPlan(action: string, current: Plan, input: { days?: number; date?: string | null }, today: string): NextPlan {
  const ok = (plan: Plan): NextPlan => ({ ok: true, plan });
  const no = (problem: StatusProblem): NextPlan => ({ ok: false, problem });
  const date = input.date || null;
  const dated = (status: Status): NextPlan => !isDate(date) ? no("invalid") : date < today ? no("past") : ok({ status, ends: date });
  switch (action) {
    case "extend": {
      const days = input.days ?? 0;
      if (!(EXTEND_DAYS as readonly number[]).includes(days)) return no("invalid");
      const now = premiumOf(current, today);
      if (!now.premium) return ok({ status: "trial", ends: addDays(today, days) });
      if (!now.ends) return no("noEnd");
      return ok({ status: now.status, ends: addDays(now.ends, days) });
    }
    case "trial": return dated("trial");
    case "gift": return date === null ? ok({ status: "gift", ends: null }) : dated("gift");
    case "basic": return ok(DEFAULT_PLAN);
    default: return no("invalid");
  }
}

/** The start of `date` (YYYY-MM-DD) in Stockholm, as an ISO time (for the log's date filter). */
export function stockholmStart(date: string) {
  const guess = Date.parse(date + "T00:00:00Z");
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Stockholm", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(guess)).map(x => [x.type, Number(x.value)]));
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess; // Stockholm ahead of UTC
  return new Date(guess - offset).toISOString();
}

/** The team's plan: the stored one (older ids read as today's), else Gratis. */
export async function teamPlan(team: string): Promise<Plan> {
  const stored = await plans().get(team);
  return stored ? { status: normalStatus(stored.status), ends: stored.ends } : DEFAULT_PLAN;
}

/** Does a club's billing (club_billing: a Stripe status, as a team's) give Premium today? */
export function clubRunning(b: { status: string; ends: string | null } | null, today: string): boolean {
  return !!b && STRIPE_STATUSES.includes(normalStatus(b.status)) && premiumOf({ status: b.status, ends: b.ends }, today).premium;
}

/** The team's Premium with its club licence (if any): the operator's running gift or trial
    wins; else a licence whose club billing runs gives its tier (no notice: the club pays);
    else the team's own. */
export function withClub(own: Premium, lic: TeamLicence | null, today: string): Premium {
  if (own.premium && (own.status === "gift" || own.status === "trial")) return own;
  if (!lic || !clubRunning(lic.billing, today)) return own;
  return { ...own, premium: true, tier: lic.tier, notice: null, source: "club", club: lic.club };
}

export async function teamPremium(team: string, now: Date = new Date()): Promise<Premium> {
  const [row, lic] = await Promise.all([plans().get(team), clubs().licenceOf(team)]);
  const today = todayIn(now);
  return withClub(premiumOf(row ?? DEFAULT_PLAN, today), lic, today);
}

/** The team's tier now, or null without Premium (the AI coach's quota). */
export async function premiumTier(team: string, now: Date = new Date()): Promise<Tier | null> {
  return (await teamPremium(team, now)).tier;
}

/** Does the team have Premium now? The one answer for every page and route that gates a
    premium feature (the editor's tools, /presentera, the phone remote's API). */
export async function hasPremium(team: string, now: Date = new Date()): Promise<boolean> {
  return (await teamPremium(team, now)).premium;
}
