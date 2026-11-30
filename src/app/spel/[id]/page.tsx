import { notFound, redirect } from "next/navigation";
import { store } from "@/lib/store";
import { currentUser, canSee } from "@/lib/auth";
import Editor from "@/components/Editor";

export default async function PlayPage({ params }: PageProps<"/spel/[id]">) {
  const me = await currentUser();
  if (!me) redirect("/login");
  const admin = me.role === "admin";
  const { id } = await params;
  const play = (await canSee(me, id)) ? await store().get(id) : null;
  if (!play) notFound();
  return <Editor initial={admin ? play : { ...play, shareToken: null }} readOnly={!admin} me={me} />;
}
