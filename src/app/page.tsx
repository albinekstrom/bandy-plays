import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { currentUser } from "@/lib/auth";
import { store } from "@/lib/store";
import { usersReady } from "@/lib/users";
import { logout } from "./login/actions";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import Rich from "@/components/Rich";
import NewPlayButton from "@/components/NewPlayButton";
import PlayList from "@/components/PlayList";

export default async function Home() {
  await connection(); // always read fresh from the store
  const t = await getT();
  const fmt = new Intl.DateTimeFormat(intlTag(await locale()), { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Stockholm" });
  const me = await currentUser();
  if (!me) redirect("/login"); // e.g. a session ended on another device
  const plays = await store().list();
  const admin = me?.role === "admin";
  const teamName = (await (await usersReady()).teamName()) ?? t.app.club;
  // the shared team account is the team: its name once is enough
  const who = me.role === "team" ? "" : ` · ${me.name.toUpperCase()}${admin ? ` ${t.home.adminTag}` : ""}`;
  return (
    <main className="page">
      <header className="top">
        <div className="title">
          <span className="kicker">{teamName}{who}</span>
          <h1>{t.home.title}</h1>
        </div>
        <div className="bar">
          {admin && <NewPlayButton />}
          <Link className="btn ghost" href="/uppstallning">{t.home.lineup}</Link>
          <Link className="btn ghost" href="/konton">{t.home.accounts}</Link>
          <form action={logout}><button className="btn ghost" type="submit">{t.home.logout}</button></form>
        </div>
      </header>
      {plays.length === 0 ? (
        <p className="empty">{admin ? <Rich text={t.home.noPlaysAdmin} /> : t.home.noPlays}</p>
      ) : (
        <PlayList canEdit={admin} plays={plays.map(p => ({ ...p, date: fmt.format(new Date(p.updatedAt)) }))} />
      )}
    </main>
  );
}
