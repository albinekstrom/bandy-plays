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
import EmptyState from "@/components/EmptyState";
import { shortWhen } from "@/lib/when";
import NewPlayButton from "@/components/NewPlayButton";
import PlayList from "@/components/PlayList";

export default async function Home() {
  await connection(); // always read fresh from the store
  const t = await getT();
  const tag = intlTag(await locale());
  const me = await currentUser();
  if (!me) redirect("/login"); // e.g. a session ended on another device
  const plays = await visible(me, await store().list()); // the team login: only what is shared
  const admin = me?.role === "admin";
  const u = await usersReady();
  const teamName = (await u.teamName()) ?? t.app.club;
  const url = admin ? await teamUrl() : null;
  const qr = url ? await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) : null;
  const shared = admin ? await u.teamPlays() : [];
  const team = me.role === "team";
  const now = new Date();
  return (
    <main className="page">
      <header className="top">
        <div className="title">
          {/* the shared team account is the team: its name once is enough */}
          <span className="kicker who">
            <span>{teamName}</span>
            {!team && <span>{me.name.toUpperCase()}</span>}
            {admin && <span className="role-tag">{t.roles.admin}</span>}
          </span>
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
        admin ? <EmptyState title={t.home.firstPlay}><NewPlayButton /></EmptyState> : <EmptyState title={t.home.noPlays} />
      ) : (
        <PlayList canEdit={admin} plays={plays.map(p => ({ ...p, date: team ? "" : shortWhen(p.updatedAt, tag, t.common, now, "Europe/Stockholm") }))} />
      )}
    </main>
  );
}
