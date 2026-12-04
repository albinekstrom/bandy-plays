import { notFound, redirect } from "next/navigation";
import { store } from "@/lib/store";
import { currentUser, canSee, forViewer } from "@/lib/auth";
import Editor from "@/components/Editor";
import { usersReady } from "@/lib/users";
import { ClubProvider } from "@/lib/club";
import { hasPremium } from "@/lib/access";
import { aiAllowed } from "@/lib/aiCoach/access";

export default async function PlayPage({ params }: PageProps<"/spel/[id]">) {
  const me = await currentUser();
  if (!me) redirect("/login");
  const admin = me.role === "admin";
  const { id } = await params;
  const play = (await canSee(me, id)) ? await store(me.team).get(id) : null;
  if (!play) notFound();
  // the team's name for the 3D view's boards and scoreboard
  const [club, premium, ai] = await Promise.all([(await usersReady()).teamName(me.team), hasPremium(me.team), aiAllowed(me.team)]);
  return <ClubProvider name={club}><Editor initial={forViewer(play, me)} readOnly={!admin} me={me} premium={premium} ai={admin && ai} /></ClubProvider>;
}
