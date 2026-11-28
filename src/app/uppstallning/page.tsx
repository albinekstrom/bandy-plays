import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { currentUser } from "@/lib/auth";
import { defaultLineup } from "@/lib/lineup";
import { readLineup } from "@/lib/lineupStore";
import LineupEditor from "@/components/LineupEditor";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.lineup.title} · ${t.app.name}` };
}

export default async function LineupPage() {
  await connection();
  const me = await currentUser();
  if (!me) redirect("/login");
  const t = await getT();
  const lineup = (await readLineup()) ?? defaultLineup();
  return (
    <main className="page lineup-page">
      <header className="top">
        <div className="title">
          <Link className="back" href="/">{t.lineup.back}</Link>
          <h1>{t.lineup.title}</h1>
        </div>
      </header>
      <LineupEditor initial={lineup} canEdit={me.role === "admin"} />
    </main>
  );
}
