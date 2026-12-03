import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { usersReady } from "@/lib/users";
import { getT } from "@/lib/i18n/server";
import Rich from "@/components/Rich";
import { shownAs } from "@/lib/clubLogin";
import Gate from "@/components/Gate";
import JoinTeamForm from "./JoinTeamForm";

/* The team link: one tap logs in to the shared, read-only team account. Logging in is a
   button (a POST), so a link preview in a chat app never logs anyone in or out. The team's
   name is the title: it is the team the player joins. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.team.title} · ${t.app.name}`, robots: { index: false, follow: false }, referrer: "same-origin" };
}

export default async function JoinTeam({ params }: PageProps<"/lag/[token]">) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) notFound();
  const t = await getT();
  const me = await currentUser();
  const u = await usersReady();
  const team = await u.teamByLink(token); // the team whose link this is
  const teamName = (team && await u.teamName(team)) || t.app.club;
  return (
    <Gate brand={t.app.name} extraFoot={<Link href="/">{t.app.madeIn}</Link>}>
      <div className="gate-head">
        <span className="kicker">{t.team.kicker}</span>
        {/* the team name is stored text: always plain, never through <Rich> */}
        <h1>{teamName}</h1>
        <p className="gate-sub">{t.team.join}</p>
      </div>
      <p className="gate-lead">{t.team.intro}</p>
      {me && me.role !== "team" && <p className="notice" role="note"><Rich text={t.team.switchNote(await shownAs(u, me.name))} /></p>}
      <JoinTeamForm token={token} />
    </Gate>
  );
}
