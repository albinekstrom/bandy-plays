/* A team's access: its status ("plan", plans.ts) decides whether its trainers may change
   anything. Set by hand on /platform until Stripe (#15) writes the same row.

   Statuses, each with an optional last day (`ends`, a date in Europe/Stockholm, inclusive):
   - trial      Provperiod: full access through `ends` (a new team: TRIAL_DAYS from its creation).
   - paid       Betalande: through `ends`; no date = until changed.
   - due        Behöver betala: full access through `ends`, the grace period (marking a team
                due sets it to GRACE_DAYS ahead); then read-only. No date = read-only at once.
   - cancelled  Uppsagd: full access through `ends`, then read-only.
   - ended      Avslutad: read-only.
   - free       Fri tillgång: through `ends`; no date = for good.
   A trial or cancellation without a date is read-only (never full access by mistake).

   Read-only ("no valid access"): the team opens and plays back its plays, comments, and its
   people look after their own accounts (password, two-factor, e-mail, sign-out); nothing of
   the team's changes: no new, changed or removed plays, share links, tags, lineup, invites or
   team link. Nothing is ever deleted. Every such route and server action asks readOnlyTeam()
   (a route answers READ_ONLY_STATUS, which the editor shows without dropping the coach's
   unsaved changes). */
import "server-only";
import { NextResponse } from "next/server";
import { plans } from "./plans";
import { usersReady } from "./users";

export const STATUSES = ["trial", "paid", "due", "cancelled", "ended", "free"] as const;
export type Status = (typeof STATUSES)[number];
export const isStatus = (v: unknown): v is Status => typeof v === "string" && (STATUSES as readonly string[]).includes(v);

/** A team's status and its last day of full access (YYYY-MM-DD, inclusive), or null. */
export type Plan = { status: Status; ends: string | null };

export const TRIAL_DAYS = 30;
/** Full access after a team is marked "due" (Behöver betala), counted from that day. */
export const GRACE_DAYS = 14;
/** The trial's last days, in which its trainers see how many are left. */
export const WARN_DAYS = 7;
/** Where a team without access is sent. */
export const CONTACT = "info@lovtac.se";
/** The answer to a write from a read-only team (Payment Required): distinct from 401/403 (who
    you are) and 409 (a newer save), so the editor can say what happened. */
export const READ_ONLY_STATUS = 402;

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

/** The plan of a team that has none stored: a trial of TRIAL_DAYS from the day it was made. */
export const defaultPlan = (createdAt: string): Plan => ({ status: "trial", ends: addDays(todayIn(new Date(createdAt)), TRIAL_DAYS) });

/** What coaches are shown: the trial's last days, payment due (still within the grace), or read-only. */
export type Banner = "trial" | "due" | "readOnly" | null;
export type Access = Plan & {
  /** May the team's trainers change anything? */
  write: boolean;
  /** Days from today to `ends` (0 = the last day; negative = past), or null without a date. */
  daysLeft: number | null;
  banner: Banner;
};

/** The access a plan gives on `today` (todayIn()). */
export function accessOf(plan: Plan, today: string): Access {
  const ends = plan.ends && isDate(plan.ends) ? plan.ends : null;
  const daysLeft = ends ? daysBetween(today, ends) : null;
  const within = daysLeft !== null && daysLeft >= 0;
  let write: boolean;
  switch (plan.status) {
    case "paid": case "free": write = ends === null || within; break;
    case "trial": case "due": case "cancelled": write = within; break;
    default: write = false; // ended, or anything unknown
  }
  const banner: Banner = !write ? "readOnly"
    : plan.status === "due" ? "due"
    : plan.status === "trial" && daysLeft !== null && daysLeft < WARN_DAYS ? "trial"
    : null;
  return { status: plan.status, ends, write, daysLeft, banner };
}

/** What the operator can do on a team's page (/platform/lag/[id]). */
export const STATUS_ACTIONS = ["extend", "trial-date", "paid", "due", "cancel", "end", "free"] as const;
export type StatusAction = (typeof STATUS_ACTIONS)[number];
export const EXTEND_DAYS = [7, 14, 30] as const;

/** The plan after `action` on `current` (today: todayIn()), or null for input that doesn't fit.
    extend: the trial gets `days` more, from its last day if that is still ahead, else from
    today. due: GRACE_DAYS of full access from today. free: no date = for good. */
export function nextPlan(action: string, current: Plan, input: { days?: number; date?: string | null }, today: string): Plan | null {
  const date = input.date || null;
  switch (action) {
    case "extend": {
      const days = input.days ?? 0;
      if (!(EXTEND_DAYS as readonly number[]).includes(days)) return null;
      const base = current.status === "trial" && current.ends && current.ends >= today ? current.ends : today;
      return { status: "trial", ends: addDays(base, days) };
    }
    case "trial-date": return isDate(date) ? { status: "trial", ends: date } : null;
    case "paid": return isDate(date) ? { status: "paid", ends: date } : null;
    case "due": return { status: "due", ends: addDays(today, GRACE_DAYS) };
    case "cancel": return isDate(date) ? { status: "cancelled", ends: date } : null;
    case "end": return { status: "ended", ends: null };
    case "free": return date === null ? { status: "free", ends: null } : isDate(date) ? { status: "free", ends: date } : null;
    default: return null;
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

/** The team's plan: the stored one, else its default trial. A team that doesn't exist has no
    access (an ended plan). */
export async function teamPlan(team: string): Promise<Plan> {
  const [stored, t] = await Promise.all([plans().get(team), (await usersReady()).team(team)]);
  if (stored) return { status: stored.status, ends: stored.ends };
  return t ? defaultPlan(t.createdAt) : { status: "ended", ends: null };
}

export async function teamAccess(team: string, now: Date = new Date()): Promise<Access> {
  return accessOf(await teamPlan(team), todayIn(now));
}

/** Is the team read-only now? Every write of a team's data (plays, share links, tags, lineup,
    invites, team link) asks this, in the route or server action itself. */
export async function readOnlyTeam(team: string) {
  return !(await teamAccess(team)).write;
}

/** The answer to a write from a read-only team. */
export const readOnlyResponse = () => NextResponse.json({ error: "read-only" }, { status: READ_ONLY_STATUS });
