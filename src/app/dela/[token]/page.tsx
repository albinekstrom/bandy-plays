import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { store } from "@/lib/store";
import { usersReady } from "@/lib/users";
import { ClubProvider } from "@/lib/club";
import { getT } from "@/lib/i18n/server";
import Editor from "@/components/Editor";
import LegalFooter from "@/components/LegalFooter";

/* A play shared with the team: anyone with the link can watch, nobody can edit. Whose team
   it is shows above the name; what Lovtac is, in a small link to the demo at the foot. */
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function SharedPlay({ params, searchParams }: PageProps<"/dela/[token]">) {
  const { token } = await params;
  const { spelare, roll } = await searchParams;
  // "Min uppgift": the player's id (older links: his position label)
  const role = typeof spelare === "string" && /^[A-Za-z0-9-]{1,64}$/.test(spelare) ? spelare
    : typeof roll === "string" && /^[A-ZÅÄÖ]{1,3}$/.test(roll) ? roll : undefined;
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) notFound();
  const play = await store().byShare(token);
  if (!play) notFound();
  const t = await getT();
  const team = await (await usersReady()).teamName();
  return (
    <ClubProvider name={team}>
      <Editor initial={play} readOnly shared role={role} />
      <LegalFooter extra={<Link href="/demo">{t.app.madeIn}</Link>} />
    </ClubProvider>
  );
}
