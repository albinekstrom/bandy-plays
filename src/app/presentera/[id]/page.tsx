import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { store } from "@/lib/store";
import Editor from "@/components/Editor";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.editor.present} · ${t.app.name}` };
}

export default async function PresentPage({ params }: PageProps<"/presentera/[id]">) {
  if (!(await currentUser())) redirect("/login");
  const play = await store().get((await params).id);
  if (!play) notFound();
  return <Editor initial={play} readOnly present />;
}
