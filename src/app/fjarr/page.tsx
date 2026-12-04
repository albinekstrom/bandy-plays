import type { Metadata } from "next";
import { redirect } from "next/navigation";
import CodeEntry from "@/components/CodeEntry";
import { currentUser } from "@/lib/auth";
import { mayUseRemote } from "@/lib/remote";
import { hasPremium } from "@/lib/access";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.remote.title} · ${t.app.name}` };
}

export default async function RemoteStart() {
  // trainers of a team with Premium only (the API refuses everyone else with 403)
  const me = await currentUser();
  if (!mayUseRemote(me)) redirect("/");
  if (!(await hasPremium(me!.team))) redirect("/premium");
  const t = await getT();
  return (
    <main className="gate">
      <div className="title"><span className="kicker">{t.remote.title}</span><h1>{t.remote.drive}</h1></div>
      <CodeEntry />
    </main>
  );
}
