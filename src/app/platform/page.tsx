import type { Metadata } from "next";
import Link from "next/link";
import { leads } from "@/lib/leads";
import { codeAsked, currentOperator } from "@/lib/platform";
import { STATUSES, isStatus, WARN_DAYS } from "@/lib/access";
import { clubList } from "@/lib/platformdata";
import { SPORTS } from "@/lib/sports";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import Gate from "@/components/Gate";
import EmptyState from "@/components/EmptyState";
import SignInForm from "./SignInForm";
import PlatformTop from "./PlatformTop";
import NewTeamForm from "./NewTeamForm";
import { markHandled } from "./actions";
import { aiMeterFailures } from "@/lib/billing";
import ResendAi from "./ResendAi";
import { formats, teamsWithAccess, type TeamView } from "./data";

/* The service owner's page. Without a platform session: only the sign-in form. Not linked
   from anywhere; noindex and no-store also come from next.config.ts.
   Signed in: teams per status, premium ending soon, overdue payments, all teams (filter, search),
   a new club and team, and the trial requests. The log is on /platform/logg. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.platform.title} · ${t.app.name}`, robots: { index: false, follow: false } };
}

export default async function Platform({ searchParams }: PageProps<"/platform">) {
  const t = await getT();
  const op = await currentOperator();
  if (!op) {
    return (
      <Gate brand={t.app.name} foot={false}>
        <div className="gate-head"><h1>{t.platform.title}</h1></div>
        <SignInForm codeAsked={codeAsked()} />
      </Gate>
    );
  }
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const status = one(sp.status), q = one(sp.q).trim().toLowerCase();
  const [list, teams, clubs, aiFailed] = await Promise.all([leads().list(), teamsWithAccess(), clubList(), aiMeterFailures()]);
  const teamName = new Map(teams.map(x => [x.id, x.name]));
  const tag = intlTag(await locale());
  const f = formats(tag);
  const P = t.platform;

  // a dated premium (trial, gift with a date, cancelled) in its last days; past_due is listed below
  const ending = teams.filter(x => x.access.premium && x.access.status !== "past_due" && x.access.daysLeft !== null && x.access.daysLeft < WARN_DAYS)
    .sort((a, b) => (a.access.daysLeft ?? 0) - (b.access.daysLeft ?? 0));
  const unpaid = teams.filter(x => x.access.status === "past_due");
  const shown = teams.filter(x =>
    (!status || (status === "none" ? !x.access.premium : x.access.status === status))
    && (!q || x.name.toLowerCase().includes(q) || (x.clubName ?? "").toLowerCase().includes(q)));

  // the paid tier with Stripe's statuses (a gift is always unlimited, a trial Premium)
  const statusCell = (x: TeamView) => x.access.source === "club" ? `${t.club.sources.club} · ${P.tiers[x.access.tier!]}`
    : P.statuses[x.access.status] + (x.access.tier === "premium_unlimited" && x.stripe?.customer ? ` · ${P.tiers[x.access.tier]}` : "");
  const accessCell = (x: TeamView) => <span className={x.access.premium ? "pf-on" : undefined}>{x.access.premium ? P.yes : P.no}</span>;
  const teamLink = (x: TeamView) => <Link href={`/platform/lag/${encodeURIComponent(x.id)}`}>{x.name}</Link>;

  return (
    <main className="admin wide">
      <PlatformTop t={t} op={op} current="overview" />

      <section className="pf-sec" aria-labelledby="pf-counts">
        <h2 id="pf-counts">{P.counts}</h2>
        <div className="plog-wrap pf-narrow">
          <table className="plog">
            <thead><tr><th>{P.colStatus}</th><th className="num">{P.colTeams}</th><th className="num">{P.colPremium}</th></tr></thead>
            <tbody>
              {STATUSES.map(s => {
                const of = teams.filter(x => x.access.status === s);
                return (
                  <tr key={s}>
                    <td><Link href={`/platform?status=${s}#pf-teams`}>{P.statuses[s]}</Link></td>
                    <td className="num">{of.length}</td>
                    <td className="num">{of.filter(x => x.access.premium).length || ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="pf-sec" aria-labelledby="pf-ending">
        <h2 id="pf-ending">{P.endingSoon(ending.length)}</h2>
        {ending.length === 0 ? <p className="gate-alt">{P.nothing}</p> : (
          <div className="plog-wrap">
            <table className="plog">
              <thead><tr><th>{P.colTeam}</th><th>{P.colClub}</th><th>{P.colStatus}</th><th>{P.colEnds}</th><th className="num">{P.colDaysLeft}</th><th className="num">{P.colPlays}</th></tr></thead>
              <tbody>{ending.map(x => (
                <tr key={x.id}><td>{teamLink(x)}</td><td>{x.clubName}</td><td>{statusCell(x)}</td><td>{f.date(x.access.ends)}</td><td className="num">{x.access.daysLeft}</td><td className="num">{x.plays}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>

      <section className="pf-sec" aria-labelledby="pf-unpaid">
        <h2 id="pf-unpaid">{P.needPay(unpaid.length)}</h2>
        {unpaid.length === 0 ? <p className="gate-alt">{P.nothing}</p> : (
          <div className="plog-wrap">
            <table className="plog">
              <thead><tr><th>{P.colTeam}</th><th>{P.colClub}</th><th>{P.colStatus}</th><th>{P.colEnds}</th><th>{P.colAccess}</th></tr></thead>
              <tbody>{unpaid.map(x => (
                <tr key={x.id}><td>{teamLink(x)}</td><td>{x.clubName}</td><td>{statusCell(x)}</td><td>{f.date(x.access.ends)}</td><td>{accessCell(x)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>

      {aiFailed.length > 0 && (
        <section className="pf-sec" aria-labelledby="pf-ai">
          <h2 id="pf-ai">{P.aiFailed(aiFailed.length)}</h2>
          <p className="gate-alt">{P.aiFailedNote}</p>
          <div className="plog-wrap">
            <table className="plog">
              <thead><tr><th>{P.colTeam}</th><th>{P.colCustomer}</th><th className="num">{P.colProposals}</th><th>{P.colActivity}</th><th>{P.colError}</th></tr></thead>
              <tbody>{aiFailed.map(x => (
                <tr key={x.id}><td>{teamName.get(x.team) ?? x.team}</td><td>{x.customer}</td><td className="num">{x.value}</td><td>{f.day(x.at)}</td><td>{x.error}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <ResendAi />
        </section>
      )}

      <section className="pf-sec" aria-labelledby="pf-teams">
        <h2 id="pf-teams">{P.teams(shown.length)}</h2>
        <form className="pf-filter" action="/platform" method="get">
          <label>{P.colStatus}
            <select name="status" className="field" defaultValue={isStatus(status) || status === "none" ? status : ""}>
              <option value="">{P.allStatuses}</option>
              {STATUSES.map(s => <option key={s} value={s}>{P.statuses[s]}</option>)}
              <option value="none">{P.noAccess}</option>
            </select>
          </label>
          <label>{P.search}<input name="q" className="field" defaultValue={one(sp.q)} placeholder={P.searchTeam} maxLength={60} /></label>
          <button className="btn ghost" type="submit">{P.show}</button>
        </form>
        {shown.length === 0 ? <p className="gate-alt">{P.noTeams}</p> : (
          <div className="plog-wrap">
            <table className="plog">
              <thead><tr>
                <th>{P.colTeam}</th><th>{P.colClub}</th><th>{P.colStatus}</th><th>{P.colEnds}</th><th>{P.colAccess}</th>
                <th className="num">{P.colCoaches}</th><th className="num">{P.colPlays}</th><th>{P.colActivity}</th>
              </tr></thead>
              <tbody>{shown.map(x => (
                <tr key={x.id}>
                  <td>{teamLink(x)}</td><td>{x.clubName}</td><td>{statusCell(x)}</td><td>{x.access.ends ? f.date(x.access.ends) : P.noEnd}</td>
                  <td>{accessCell(x)}</td><td className="num">{x.coaches}</td><td className="num">{x.plays}</td><td>{f.day(x.lastActivity)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>

      <section className="pf-sec" aria-labelledby="pf-new">
        <h2 id="pf-new">{P.newTeam}</h2>
        <p className="acc-note">{P.newTeamNote}</p>
        <NewTeamForm clubs={clubs.map(c => ({ id: c.id, name: c.name }))} sports={Object.keys(SPORTS).map(id => ({ id, name: t.sports[id as keyof typeof t.sports]?.name ?? id }))} />
      </section>

      <section className="pf-sec" aria-labelledby="pf-leads">
        <h2 id="pf-leads">{P.leads(list.length)}</h2>
        {list.length === 0 && <EmptyState small title={P.none} />}
        <ul className="lead-list">
          {list.map(l => (
            <li key={l.id} className={l.handledAt ? "lead handled" : "lead"}>
              <div className="lead-head">
                <strong>{l.name}</strong>
                <span>{l.club}, {l.team}</span>
                <time className="lead-date" dateTime={l.createdAt}>{f.when(l.createdAt)}</time>
              </div>
              <div className="lead-contact"><a href={`mailto:${l.email}`}>{l.email}</a>{l.phone && <span>{l.phone}</span>}</div>
              {l.message && <p className="lead-msg">{l.message}</p>}
              {l.handledAt
                ? <div className="gate-alt">{P.handledAt(f.day(l.handledAt))}</div>
                : <form action={markHandled}><input type="hidden" name="id" value={l.id} /><button className="btn ghost" type="submit">{P.markHandled}</button></form>}
            </li>
          ))}
        </ul>
      </section>

      <p><Link className="gate-go" href="/platform/logg">{P.fullLog}</Link></p>
    </main>
  );
}
