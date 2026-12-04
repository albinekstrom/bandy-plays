import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { sharedPlay } from "@/lib/store";
import { usersReady } from "@/lib/users";
import { ClubProvider } from "@/lib/club";
import { hasPremium } from "@/lib/access";
import { getT } from "@/lib/i18n/server";
import Editor from "@/components/Editor";
import LegalFooter from "@/components/LegalFooter";

/* A play shared with the team: anyone with the link can watch, nobody can edit. Whose team
   it is shows above the name; what Lovtac is, in a small link to the demo at the foot. */
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "same-origin" };

export default async function SharedPlay({ params, searchParams }: PageProps<"/dela/[token]">) {
  const { token } = await params;
  const { spelare, roll } = await searchParams;
  // "Min uppgift": the player's id (older links: his position label)
  const role = typeof spelare === "string" && /^[A-Za-z0-9-]{1,64}$/.test(spelare) ? spelare
    : typeof roll === "string" && /^[A-ZÅÄÖ]{1,3}$/.test(roll) ? roll : undefined;
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) notFound();
  const found = await sharedPlay(token);
  if (!found) notFound();
  const { play } = found;
  const t = await getT();
  // the team the play is from: its name, and Premium if the team has it
  const [team, premium] = await Promise.all([(await usersReady()).teamName(found.team), hasPremium(found.team)]);
  return (
    <ClubProvider name={team}>
      <Editor initial={play} readOnly shared role={role} premium={premium} />
      <LegalFooter extra={<Link href="/demo">{t.app.madeIn}</Link>} />
    </ClubProvider>
  );
}
