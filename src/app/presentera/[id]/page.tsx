import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { currentUser, canSee } from "@/lib/auth";
import { store } from "@/lib/store";
import Editor from "@/components/Editor";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.editor.present} · ${t.app.name}` };
}

export default async function PresentPage({ params }: PageProps<"/presentera/[id]">) {
  const me = await currentUser();
  if (!me) redirect("/login");
  const { id } = await params;
  const play = (await canSee(me, id)) ? await store().get(id) : null;
  if (!play) notFound();
  return <Editor initial={play} readOnly present />;
}
