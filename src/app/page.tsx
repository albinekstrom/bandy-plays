import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { currentUser, visible } from "@/lib/auth";
import QRCode from "qrcode";
import { teamUrl } from "@/lib/siteUrl";
import ShareTeam from "@/components/ShareTeam";
import { store } from "@/lib/store";
import { usersReady } from "@/lib/users";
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
  const plays = await visible(me, await store().list()); // the team login: only what is shared
  const admin = me?.role === "admin";
  const u = await usersReady();
  const teamName = (await u.teamName()) ?? t.app.club;
  const url = admin ? await teamUrl() : null;
  const qr = url ? await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) : null;
  const shared = admin ? await u.teamPlays() : [];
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
          {admin && <ShareTeam plays={plays.map(p => ({ id: p.id, name: p.name }))} shared={shared} url={url} qr={qr} />}
          <Link className="btn ghost" href="/konton">{t.home.accounts}</Link>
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
