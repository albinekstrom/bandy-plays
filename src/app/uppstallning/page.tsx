import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { currentUser } from "@/lib/auth";
import { defaultLineup } from "@/lib/lineup";
import { readLineup } from "@/lib/lineupStore";
import LineupEditor from "@/components/LineupEditor";
import { getT } from "@/lib/i18n/server";
import { usersReady } from "@/lib/users";
import { readOnlyTeam } from "@/lib/access";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.lineup.title} · ${t.app.name}` };
}

export default async function LineupPage() {
  await connection();
  const me = await currentUser();
  if (!me) redirect("/login");
  const lineup = (await readLineup(me.team)) ?? defaultLineup();
  const teamName = (await (await usersReady()).teamName(me.team)) ?? (await getT()).app.club;
  // a trainer of a team without valid access watches, and is told why (the action refuses too)
  const locked = me.role === "admin" && (await readOnlyTeam(me.team));
  return (
    <main className="page lineup-page">
      <LineupEditor initial={lineup} canEdit={me.role === "admin" && !locked} team={me.role === "team"} teamReadOnly={locked} teamName={teamName} />
    </main>
  );
}
