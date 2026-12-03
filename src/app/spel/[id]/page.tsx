import { notFound, redirect } from "next/navigation";
import { store } from "@/lib/store";
import { currentUser, canSee, forViewer } from "@/lib/auth";
import Editor from "@/components/Editor";
import { usersReady } from "@/lib/users";
import { ClubProvider } from "@/lib/club";
import { readOnlyTeam } from "@/lib/access";

export default async function PlayPage({ params }: PageProps<"/spel/[id]">) {
  const me = await currentUser();
  if (!me) redirect("/login");
  const admin = me.role === "admin";
  const { id } = await params;
  const play = (await canSee(me, id)) ? await store(me.team).get(id) : null;
  if (!play) notFound();
  // a trainer of a team without valid access watches like a player (the API refuses his writes too)
  const locked = admin && (await readOnlyTeam(me.team));
  // the team's name for the 3D view's boards and scoreboard
  const club = await (await usersReady()).teamName(me.team);
  return <ClubProvider name={club}><Editor initial={forViewer(play, me)} readOnly={!admin || locked} teamReadOnly={locked} me={me} /></ClubProvider>;
}
