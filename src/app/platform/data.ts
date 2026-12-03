import "server-only";
import { teamList, type TeamInfo } from "@/lib/platformdata";
import { plans } from "@/lib/plans";
import { accessOf, defaultPlan, todayIn, type Access } from "@/lib/access";

export type TeamView = TeamInfo & { access: Access; stored: boolean };

/** Every team with its access today (a team without a stored status: its default trial). */
export async function teamsWithAccess(now = new Date()): Promise<TeamView[]> {
  const [teams, stored] = await Promise.all([teamList(), plans().all()]);
  const today = todayIn(now);
  return teams.map(t => {
    const p = stored.get(t.id);
    return { ...t, stored: !!p, access: accessOf(p ? { status: p.status, ends: p.ends } : defaultPlan(t.createdAt), today) };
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
