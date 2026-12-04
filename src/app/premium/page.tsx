import type { Metadata } from "next";
import Link from "next/link";
import { currentUser } from "@/lib/auth";
import { plans } from "@/lib/plans";
import { aiOveragePrice, aiQuota, normalStatus, premiumOf, todayIn, unlimitedPrice, withClub, DEFAULT_PLAN, STRIPE_STATUSES, type Tier } from "@/lib/access";
import { clubs } from "@/lib/clubs";
import { clubList } from "@/lib/platformdata";
import { stripeConfig } from "@/lib/stripe";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import Icon from "@/components/Icon";
import Rich from "@/components/Rich";
import LangSwitch from "@/components/LangSwitch";
import { premiumState } from "@/components/PremiumNotice";
import PremiumButton from "./Buttons";

/* What Premium is (open to anyone: see proxy.ts): Gratis, Premium and Premium Obegränsad side
   by side, and for a coach of a team its plan and the way to buy, switch or manage it.
   Players (the team login) and visitors only read. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.premium.title} · ${t.app.name}` };
}

export default async function PremiumPage({ searchParams }: PageProps<"/premium">) {
  const t = await getT();
  const P = t.premium;
  const me = await currentUser();
  const admin = me?.role === "admin";
  const row = me ? await plans().get(me.team) : null;
  const lic = me ? await clubs().licenceOf(me.team) : null;
  const today = todayIn();
  // a club's licence (#60) comes before the team's own plan, unless the operator's gift or trial runs
  const now = withClub(premiumOf(row ?? DEFAULT_PLAN, today), lic, today);
  const club = now.source === "club" ? (await clubList()).find(c => c.id === now.club)?.name ?? "" : null;
  const fmt = new Intl.DateTimeFormat(intlTag(await locale()), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const date = (d: string) => fmt.format(new Date(d + "T00:00:00Z"));
  const cfg = stripeConfig();
  // a Stripe subscription Stripe still bills (also past_due after the grace): manage it, never buy a second
  const paying = !!row?.stripe.subscription && !!row.stripe.customer && STRIPE_STATUSES.includes(normalStatus(row.status));
  // premium for good from the operator: nothing to buy
  const forGood = now.premium && now.status === "gift" && !now.ends;
  const thanks = (await searchParams).klart === "1";
  const names: Record<Tier, string> = { premium: P.name, premium_unlimited: P.unlimitedName };

  /** A paid tier's button for this coach: choose it, switch to it, or nothing (his tier). */
  const button = (tier: Tier) => {
    if (!admin || forGood || club !== null) return null;
    if (paying && now.premium && now.tier === tier) return <p className="prem-yours">{P.yours}</p>;
    const off = !cfg || (tier === "premium_unlimited" && !cfg.priceUnlimited);
    const label = paying ? P.switchTo(names[tier]) : tier === "premium" ? P.choosePremium : P.chooseUnlimited;
    return <PremiumButton tier={tier} label={label} primary={!paying} off={off} />;
  };

  return (
    <main className="page prem-page">
      <header className="prem-top">
        <Link className="gate-go" href={me ? "/" : "/demo"}><Icon name="left" size={18} />{me ? t.home.plays : t.demo.back}</Link>
        <LangSwitch />
      </header>
      <div className="title"><h1>{P.title}</h1></div>
      <p className="prem-lead">{P.lead}</p>

      {thanks && <p className="notice" role="status">{P.thanks}</p>}

      <div className="prem">
        <section className="prem-col" aria-labelledby="prem-free">
          <h2 id="prem-free" className="prem-h">{P.freeTitle}</h2>
          <p className="prem-tag">{P.freePrice}</p>
          <ul className="l-checks prem-list">
            {P.freeItems.map(x => <li key={x}><Icon name="check" size={20} />{x}</li>)}
          </ul>
        </section>
        <section className="prem-col on" aria-labelledby="prem-plus">
          <h2 id="prem-plus" className="prem-h">{P.name}</h2>
          <p className="prem-tag">{P.price}</p>
          <p className="acc-note prem-also">{P.alsoFree}</p>
          <ul className="l-checks prem-list">
            {P.premiumItems.map(x => <li key={x}><Icon name="check" size={20} />{x}</li>)}
          </ul>
          <p className="acc-note">{P.aiIncluded(aiQuota(), aiOveragePrice())}</p>
          {button("premium")}
        </section>
        <section className="prem-col on" aria-labelledby="prem-unl">
          <h2 id="prem-unl" className="prem-h">{P.unlimitedName}</h2>
          <p className="prem-tag">{P.unlimitedPrice(unlimitedPrice())}</p>
          <p className="acc-note prem-also">{P.alsoPremium}</p>
          <ul className="l-checks prem-list">
            <li><Icon name="check" size={20} />{P.aiUnlimited}</li>
          </ul>
          {button("premium_unlimited")}
        </section>
      </div>
      <p className="acc-note">{P.perTeam} {P.inclVat} {P.cancelAnytime}.</p>

      <section className="prem-mine" aria-live="polite">
        {!me ? <p><Rich text={P.visitor} /></p> : <>
          <p className="prem-state">{club !== null ? P.clubLicence(now.tier === "premium_unlimited" ? P.unlimitedName : P.name, club) : premiumState(t, now, date)}</p>
          {lic?.replaced && <p className="acc-note">{P.clubReplaced}</p>}
          {club !== null ? <p className="acc-note">{P.clubPays}</p>
            : !admin ? <p className="acc-note">{P.onlyCoach}</p>
            : paying ? <>
              <PremiumButton tier={null} label={P.manage} off={!cfg} />
              <p className="acc-note">{P.manageNote}</p>
            </>
            : !cfg && !forGood && <p className="acc-note">{P.notSetUp}</p>}
        </>}
      </section>
    </main>
  );
}
