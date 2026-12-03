import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { invites, INVITE_TOKEN_RE } from "@/lib/invites";
import { usersReady } from "@/lib/users";
import { getT } from "@/lib/i18n/server";
import Rich from "@/components/Rich";
import Gate from "@/components/Gate";
import InviteForm from "./InviteForm";

/* An invite from a trainer: make your own account, an admin in the team. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.invite.title} · ${t.app.name}`, robots: { index: false, follow: false }, referrer: "same-origin" };
}

export default async function InvitePage({ params }: PageProps<"/inbjudan/[token]">) {
  const { token } = await params;
  if (!INVITE_TOKEN_RE.test(token)) notFound();
  const t = await getT();
  const team = await invites().valid(token); // the team the invite is into
  const ok = !!team;
  const teamName = (team && await (await usersReady()).teamName(team)) || t.app.club;
  return (
    // the consent line links the legal pages where the account is made; elsewhere the footer does
    <Gate brand={t.app.name} foot={!ok}>
      <div className="gate-head">
        {/* the team name is stored text: always plain, never through <Rich> */}
        <span className="kicker">{teamName}</span>
        <h1>{t.invite.title}</h1>
      </div>
      {ok ? <>
        <p className="gate-lead">{t.invite.intro(teamName)}</p>
        <InviteForm token={token} />
        <p className="gate-alt"><Rich text={t.invite.consent} /></p>
      </> : <p className="gate-lead">{t.errors.inviteInvalid}</p>}
    </Gate>
  );
}
