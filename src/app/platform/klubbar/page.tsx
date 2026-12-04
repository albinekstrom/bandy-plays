import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { currentOperator } from "@/lib/platform";
import { accountList, accountsCreated, clubList, teamList } from "@/lib/platformdata";
import { clubs, domainOf, domainMatches, requestRoute, ADMIN_WINDOW_DAYS, type ClubRequest } from "@/lib/clubs";
import { usersReady } from "@/lib/users";
import { shownNames } from "@/lib/clubLogin";
import { dashboardUrl } from "@/lib/stripe";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import EmptyState from "@/components/EmptyState";
import PlatformTop from "../PlatformTop";
import { clubAdminOp, decideClubRequestOp } from "../actions";
import { formats } from "../data";
import { DomainForm, VerifyForm } from "./forms";

/* Clubs (operator only, else 404): requests to become club admin with what speaks for and
   against each (the address's domain against the club's official one, the account's age,
   his teams and plays, the club's other coaches and admins, his earlier requests) and the
   actions that are the operator's (the club has no admins, or they have had
   ADMIN_WINDOW_DAYS): approve, deny, verify through the club's official address. Then the
   answered requests, and every club with its domain, admins (replace, remove) and licences. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.platform.clubs} · ${t.platform.title} · ${t.app.name}`, robots: { index: false, follow: false } };
}

export default async function ClubsPage() {
  const op = await currentOperator();
  if (!op) notFound();
  const t = await getT();
  const P = t.platform;
  const f = formats(intlTag(await locale()));
  const store = clubs();
  const [all, teams, people, created, requests, billing, domains] = await Promise.all([
    clubList(), teamList(), accountList(), accountsCreated(), store.requests(), store.allBilling(), store.domains(),
  ]);
  const admins = new Map(await Promise.all(all.map(async c => [c.id, await store.admins(c.id)] as const)));
  const u = await usersReady();
  const shown = await shownNames(u, [...requests.map(r => r.name), ...[...admins.values()].flat().map(a => a.name), ...people.filter(p => p.role === "admin").map(p => p.name)]);
  const clubName = (id: string) => all.find(c => c.id === id)?.name ?? id;
  const clubTeams = (club: string) => teams.filter(x => x.clubId === club);
  const coachesOf = (club: string) => people.filter(p => p.role === "admin" && p.teams.some(id => clubTeams(club).some(x => x.id === id)));
  const pending = requests.filter(r => r.status === "pending");
  const decided = requests.filter(r => r.status !== "pending").slice(0, 30);
  const now = new Date().valueOf(); // this request's time (a server component renders once)

  const signals = (r: ClubRequest) => {
    const domain = domains.get(r.club) ?? null;
    const own = domainOf(r.email) ?? "";
    const match = domainMatches(r.email, domain);
    const his = clubTeams(r.club).filter(x => people.find(p => p.name === r.name)?.teams.includes(x.id));
    const made = created.get(r.name);
    const earlier = requests.filter(x => x.name === r.name && x.id !== r.id);
    return [
      { ok: match === true, bad: match === false, text: match === null ? P.sigDomainNone(own) : match ? P.sigDomainMatch(domain!) : P.sigDomainOther(own, domain!) },
      { text: made ? P.sigAge(Math.floor((now - Date.parse(made)) / 86400_000)) : P.sigAgeUnknown },
      { text: P.sigTeams(his.map(x => x.name).join(", ") || "–", his.reduce((n, x) => n + x.plays, 0)) },
      { text: P.sigOthers(coachesOf(r.club).filter(c => c.name !== r.name).length) },
      { text: P.sigAdmins(admins.get(r.club)?.length ?? 0) },
      { bad: earlier.some(x => x.status === "denied"), text: P.sigEarlier(earlier.length, earlier.filter(x => x.status === "denied").length) },
    ];
  };

  return (
    <main className="admin wide">
      <PlatformTop t={t} op={op} current="clubs" />

      <section className="pf-sec" aria-labelledby="pf-creq">
        <h2 id="pf-creq">{P.clubRequests(pending.length)}</h2>
        {pending.length === 0 && <EmptyState small title={P.none} />}
        <ul className="lead-list">
          {pending.map(r => {
            const route = requestRoute(r, (admins.get(r.club)?.length ?? 0) > 0, now);
            return (
              <li key={r.id} className="lead">
                <div className="lead-head">
                  <strong>{shown.get(r.name) ?? r.name}</strong>
                  <span>{clubName(r.club)}</span>
                  <time className="lead-date" dateTime={r.createdAt}>{f.when(r.createdAt)}</time>
                </div>
                <div className="lead-contact">
                  {r.role && <span>{t.club.roles[r.role]}</span>}
                  <a href={`mailto:${r.email}`}>{r.email}</a>
                  {r.phone && <a href={`tel:${r.phone.replace(/[^0-9+]/g, "")}`}>{r.phone}</a>}
                  <span className="plog-ip">{r.name}</span>
                </div>
                {r.note && <p className="lead-msg">{r.note}</p>}
                <ul className="pf-signals">
                  {signals(r).map((s, i) => <li key={i} className={s.bad ? "pf-off" : s.ok ? "pf-on" : undefined}>{s.text}</li>)}
                </ul>
                {route === "admins" ? (
                  <p className="gate-alt">{P.waitAdmins(f.day(new Date(Date.parse(r.createdAt) + ADMIN_WINDOW_DAYS * 86400_000).toISOString()))}</p>
                ) : (
                  <div className="pf-actions">
                    <form action={decideClubRequestOp} className="pf-act">
                      <input type="hidden" name="id" value={r.id} />
                      <div className="code-row">
                        <button className="btn sm" type="submit" name="do" value="approve">{P.approve}</button>
                        <button className="btn ghost sm danger" type="submit" name="do" value="deny">{P.deny}</button>
                      </div>
                    </form>
                    <VerifyForm id={r.id} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section className="pf-sec" aria-labelledby="pf-cdone">
        <h2 id="pf-cdone">{P.clubDecided}</h2>
        {decided.length === 0 ? <p className="gate-alt">{P.nothing}</p> : (
          <div className="plog-wrap">
            <table className="plog">
              <thead><tr><th>{P.colWhen}</th><th>{P.colName}</th><th>{P.colClub}</th><th>{P.colStatus}</th><th>{P.colBy}</th></tr></thead>
              <tbody>{decided.map(r => (
                <tr key={r.id} className={r.status === "denied" ? "bad" : undefined}>
                  <td>{f.when(r.decidedAt)}</td><td>{shown.get(r.name) ?? r.name}</td><td>{clubName(r.club)}</td>
                  <td>{P.requestStatus[r.status]}</td><td>{(r.how && P.how[r.how]) ?? ""}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>

      <section className="pf-sec" aria-labelledby="pf-clubs">
        <h2 id="pf-clubs">{P.clubs}</h2>
        {all.length === 0 ? <p className="gate-alt">{P.noClubs}</p> : (
          <ul className="lead-list">
            {all.map(c => {
              const list = admins.get(c.id) ?? [];
              const b = billing.get(c.id);
              const others = coachesOf(c.id).filter(p => !list.some(a => a.name === p.name));
              return (
                <li key={c.id} className="lead">
                  <div className="lead-head"><strong>{c.name}</strong><span>{clubTeams(c.id).map(x => x.name).join(", ")}</span></div>
                  <span className="pf-act-h">{P.domain}</span>
                  <DomainForm club={c.id} domain={domains.get(c.id) ?? null} />
                  <span className="pf-act-h">{P.clubAdmins}</span>
                  {list.length === 0 ? <p className="gate-alt">{P.nothing}</p> : (
                    <ul className="acc-rows">
                      {list.map(a => (
                        <li key={a.name}>
                          <span className="acc-name">{shown.get(a.name) ?? a.name}</span>
                          <form action={clubAdminOp} className="code-row">
                            <input type="hidden" name="club" value={c.id} />
                            <input type="hidden" name="name" value={a.name} />
                            {others.length > 0 && <>
                              <select name="next" className="field" aria-label={P.replaceWith}>{others.map(o => <option key={o.name} value={o.name}>{shown.get(o.name) ?? o.name}</option>)}</select>
                              <button className="btn ghost sm" type="submit" name="do" value="replace">{P.replace}</button>
                            </>}
                            {list.length > 1 && <button className="btn ghost sm danger" type="submit" name="do" value="remove">{P.remove}</button>}
                          </form>
                        </li>
                      ))}
                    </ul>
                  )}
                  {list.length === 1 && <p className="acc-note">{P.lastAdmin}</p>}
                  {b && (b.qty.premium > 0 || b.qty.premium_unlimited > 0 || b.customer) && (
                    <p className="acc-note">
                      {P.licences}: {P.licenceCount(b.qty.premium, b.qty.premium_unlimited)} · {P.statuses[b.status] ?? b.status}
                      {b.customer && <> · <a className="gate-go" href={dashboardUrl("customers", b.customer)} target="_blank" rel="noreferrer">{b.customer}</a></>}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <p><Link className="gate-go" href="/platform/logg">{P.fullLog}</Link></p>
    </main>
  );
}
