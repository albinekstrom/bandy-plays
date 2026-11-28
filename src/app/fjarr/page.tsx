import type { Metadata } from "next";
import CodeEntry from "@/components/CodeEntry";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.remote.title} · ${t.app.name}` };
}

export default async function RemoteStart() {
  const t = await getT();
  return (
    <main className="gate">
      <div className="title"><span className="kicker">{t.remote.title}</span><h1>{t.remote.drive}</h1></div>
      <CodeEntry />
    </main>
  );
}
