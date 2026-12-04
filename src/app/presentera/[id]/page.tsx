import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { currentUser, canSee, forViewer } from "@/lib/auth";
import { mayUseRemote } from "@/lib/remote";
import { store } from "@/lib/store";
import Editor from "@/components/Editor";
import { getT } from "@/lib/i18n/server";
import { hasPremium } from "@/lib/access";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.editor.present} · ${t.app.name}` };
}

export default async function PresentPage({ params }: PageProps<"/presentera/[id]">) {
  const me = await currentUser();
  if (!me) redirect("/login");
  if (!(await hasPremium(me.team))) redirect("/premium"); // presentation mode is Premium
  const { id } = await params;
  const play = (await canSee(me, id)) ? await store(me.team).get(id) : null;
  if (!play) notFound();
  return <Editor initial={forViewer(play, me)} readOnly present remote={mayUseRemote(me)} premium />;
}
