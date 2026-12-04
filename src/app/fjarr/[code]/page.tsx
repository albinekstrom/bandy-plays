import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { mayUseRemote } from "@/lib/remote";
import { hasPremium } from "@/lib/access";
import RemoteControl from "@/components/RemoteControl";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.remote.title} · ${t.app.name}` };
}

export default async function RemotePage({ params }: PageProps<"/fjarr/[code]">) {
  // trainers of a team with Premium only (the API refuses everyone else with 403)
  const me = await currentUser();
  if (!mayUseRemote(me)) redirect("/");
  if (!(await hasPremium(me!.team))) redirect("/premium");
  const { code } = await params;
  if (!/^\d{4}$/.test(code)) notFound();
  return <RemoteControl code={code} />;
}
