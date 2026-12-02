import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { usersReady } from "@/lib/users";
import { getT } from "@/lib/i18n/server";
import Rich from "@/components/Rich";
import LangSwitch from "@/components/LangSwitch";
import LegalFooter from "@/components/LegalFooter";
import JoinTeamForm from "./JoinTeamForm";

/* The team link: one tap logs in to the shared, read-only team account. Logging in is a
   button (a POST), so a link preview in a chat app never logs anyone in or out. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.team.title} · ${t.app.name}`, robots: { index: false, follow: false }, referrer: "same-origin" };
}

export default async function JoinTeam({ params }: PageProps<"/lag/[token]">) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) notFound();
  const t = await getT();
  const me = await currentUser();
  const teamName = (await (await usersReady()).teamName()) ?? t.app.club;
  return (
    <main className="gate">
      <div className="title"><span className="kicker">{teamName}</span><h1>{t.team.title}</h1></div>
      <p className="gate-alt">{t.team.intro}</p>
      {me && me.role !== "team" && <p className="notice" role="note"><Rich text={t.team.switchNote(me.name.toUpperCase())} /></p>}
      <JoinTeamForm token={token} />
      <LangSwitch />
      <LegalFooter />
    </main>
  );
}
