import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { store } from "@/lib/store";
import Editor from "@/components/Editor";
import LegalFooter from "@/components/LegalFooter";

/* A play shared with the team: anyone with the link can watch, nobody can edit. */
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "same-origin" };

export default async function SharedPlay({ params, searchParams }: PageProps<"/dela/[token]">) {
  const { token } = await params;
  const { spelare, roll } = await searchParams;
  // "Min uppgift": the player's id (older links: his position label)
  const role = typeof spelare === "string" && /^[A-Za-z0-9-]{1,64}$/.test(spelare) ? spelare
    : typeof roll === "string" && /^[A-ZÅÄÖ]{1,3}$/.test(roll) ? roll : undefined;
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) notFound();
  const play = await store().byShare(token);
  if (!play) notFound();
  return <><Editor initial={play} readOnly shared role={role} /><LegalFooter /></>;
}
