import "server-only";
import { teamList, type TeamInfo } from "@/lib/platformdata";
import { plans, type Billing } from "@/lib/plans";
import { premiumOf, todayIn, withClub, DEFAULT_PLAN, type Premium } from "@/lib/access";
import { clubs } from "@/lib/clubs";

export type TeamView = TeamInfo & { access: Premium; stripe: Billing | null };

/** Every team with its plan today (a team without a stored status: Gratis), a club licence
    included (access.ts withClub). */
export async function teamsWithAccess(now = new Date()): Promise<TeamView[]> {
  const [teams, stored, licences, billing] = await Promise.all([teamList(), plans().all(), clubs().allLicences(), clubs().allBilling()]);
  const today = todayIn(now);
  return teams.map(t => {
    const p = stored.get(t.id);
    const l = licences.get(t.id);
    const lic = l ? { club: l.club, tier: l.tier, replaced: l.replaced, billing: billing.get(l.club) ?? null } : null;
    return { ...t, stripe: p?.stripe ?? null, access: withClub(premiumOf(p ?? DEFAULT_PLAN, today), lic, today) };
  });
}

/** Formatters for /platform: times and days in Stockholm; a plan's date (YYYY-MM-DD) as it is. */
export function formats(tag: string) {
  const when = new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Stockholm" });
  const day = new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeZone: "Europe/Stockholm" });
  const date = new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeZone: "UTC" });
  return {
    when: (iso: string | null) => (iso ? when.format(new Date(iso)) : ""),
    day: (iso: string | null) => (iso ? day.format(new Date(iso)) : ""),
    date: (d: string | null) => (d ? date.format(new Date(d + "T00:00:00Z")) : ""),
  };
}
