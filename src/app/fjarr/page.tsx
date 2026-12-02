import type { Metadata } from "next";
import { redirect } from "next/navigation";
import CodeEntry from "@/components/CodeEntry";
import { currentUser } from "@/lib/auth";
import { mayUseRemote } from "@/lib/remote";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.remote.title} · ${t.app.name}` };
}

export default async function RemoteStart() {
  // trainers only (the API refuses everyone else with 403)
  if (!mayUseRemote(await currentUser())) redirect("/");
  const t = await getT();
  return (
    <main className="gate">
      <div className="title"><span className="kicker">{t.remote.title}</span><h1>{t.remote.drive}</h1></div>
      <CodeEntry />
    </main>
  );
}
