import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { currentUser, visible } from "@/lib/auth";
import QRCode from "qrcode";
import { siteUrl, teamUrl } from "@/lib/siteUrl";
import ShareTeam from "@/components/ShareTeam";
import { store } from "@/lib/store";
import { comments } from "@/lib/comments";
import { usersReady } from "@/lib/users";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import EmptyState from "@/components/EmptyState";
import { shortWhen } from "@/lib/when";
import NewPlayButton from "@/components/NewPlayButton";
import PlayList from "@/components/PlayList";
import AppHeader from "@/components/AppHeader";
import { shownAs } from "@/lib/clubLogin";
import FormationRink from "@/components/FormationRink";
import Landing from "@/components/landing/Landing";
import Icon from "@/components/Icon";
import PremiumNotice from "@/components/PremiumNotice";
import { needsEmail } from "@/lib/emails";
import EmailPrompt from "@/components/EmailPrompt";
import { hasPremium, teamPremium } from "@/lib/access";
import { clubAdminOf } from "@/lib/clubadmin";
import { ForgetOffline, OfflineBar } from "@/components/OfflineKeep";
import { accountOf } from "@/lib/offline/copies";

/* "/": a visitor gets the start page (lovtac.se, public: see proxy.ts), a signed-in account
   the team's playbook. Only the visitor's page is indexed. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  if (await currentUser()) return { title: `${t.home.title} · ${t.app.name}` };
  const lang = await locale();
  const url = await siteUrl("/");
  return {
    title: t.landing.metaTitle,
    description: t.landing.metaDescription,
    metadataBase: new URL(url),
    alternates: { canonical: "/" },
    robots: { index: true, follow: true },
    openGraph: {
      type: "website",
      url: "/",
      siteName: t.app.name,
      title: t.landing.metaTitle,
      description: t.landing.metaDescription,
      locale: lang === "sv" ? "sv_SE" : "en_GB",
      images: [{ url: "/media/3d-hall.webp", width: 1470, height: 655, alt: t.landing.threeAlt }],
    },
    twitter: { card: "summary_large_image", title: t.landing.metaTitle, description: t.landing.metaDescription, images: ["/media/3d-hall.webp"] },
  };
}

export default async function Home() {
  await connection(); // always read fresh from the store
  const t = await getT();
  const me = await currentUser();
  // a visitor, or a session that ended on another device: no plays stay kept on this device
  if (!me) return <><Landing /><ForgetOffline /></>;
  const tag = intlTag(await locale());
  const plays = await visible(me, await store(me.team).list()); // his team's; the team login: only what is shared
  const admin = me.role === "admin";
  const team = me.role === "team";
  const u = await usersReady();
  const teamName = (await u.teamName(me.team)) ?? t.app.club;
  const url = admin ? await teamUrl(me.team) : null;
  const qr = url ? await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) : null;
  const shared = admin ? await u.teamPlays(me.team) : [];
  const counts = await comments().counts(plays.map(p => p.id));
  const premium = admin ? await teamPremium(me.team) : null; // a failed payment or a trial's last days
  const clubAdmin = admin && !!(await clubAdminOf(me)); // the club page is a tab for him
  // a trainer without an address must give one (EmailPrompt); an old unconfirmed one is offered
  const askEmail = admin && (await needsEmail(me));
  const oldEmail = askEmail ? (await u.email(me.name))?.email ?? null : null;
  const plan = premium ? premium.premium : await hasPremium(me.team); // kept with the offline copies
  const now = new Date();
  return (
    <main className="page">
      <AppHeader t={t} team={teamName} me={me} shown={await shownAs(u, me.name)} current="plays" club={clubAdmin} actions={admin && <>
        <ShareTeam plays={plays.map(p => ({ id: p.id, name: p.name }))} shared={shared} url={url} qr={qr} />
        <NewPlayButton />
      </>} />
      <PremiumNotice t={t} premium={premium} tag={tag} />
      {/* always there for a trainer: after saving it stays mounted to show the notice */}
      {admin && <EmailPrompt open={askEmail} email={oldEmail} />}
      <OfflineBar who={{ account: accountOf(me), name: me.name, role: me.role, club: teamName }} premium={plan}
        list={plays.map(p => ({ id: p.id, updatedAt: p.updatedAt }))} canSaveAll={admin && plays.length > 0} />
      {plays.length === 0 ? (
        admin ? (
          <section className="first-play" aria-labelledby="first-play">
            <FormationRink />
            <h2 id="first-play">{t.home.firstPlay}</h2>
            <p>{t.home.firstPlayText}</p>
            <NewPlayButton big />
            <Link className="gate-go" href="/demo">{t.home.seeDemo}<Icon name="right" size={18} /></Link>
          </section>
        ) : <EmptyState title={team ? t.home.noPlaysTeam : t.home.noPlays} />
      ) : (
        <PlayList canEdit={admin} plays={plays.map(p => ({
          ...p,
          shared: admin && shared.includes(p.id),
          comments: counts[p.id] ?? 0,
          date: team ? "" : shortWhen(p.updatedAt, tag, t.common, now, "Europe/Stockholm"),
        }))} />
      )}
    </main>
  );
}
