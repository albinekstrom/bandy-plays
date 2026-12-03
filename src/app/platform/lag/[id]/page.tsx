import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { currentOperator } from "@/lib/platform";
import { accountList } from "@/lib/platformdata";
import { plans } from "@/lib/plans";
import { invites } from "@/lib/invites";
import { EXTEND_DAYS, GRACE_DAYS, todayIn } from "@/lib/access";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import PlatformTop from "../../PlatformTop";
import InviteLink from "../../InviteLink";
import { addNote, changeStatus } from "../../actions";
import { formats, teamsWithAccess } from "../../data";

/* One team (operator only, else 404): club, sport, coaches, plays, its status and history,
   the status actions, notes and a coach invite. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.platform.title} · ${t.app.name}`, robots: { index: false, follow: false } };
}

export default async function TeamPage({ params, searchParams }: PageProps<"/platform/lag/[id]">) {
  const op = await currentOperator();
  if (!op) notFound();
  const { id } = await params;
  const fel = (await searchParams).fel; // a refused status change (changeStatus)
  const team = (await teamsWithAccess()).find(x => x.id === id);
  if (!team) notFound();
  const t = await getT();
  const P = t.platform;
  const f = formats(intlTag(await locale()));
  const [people, history, notes, pending] = await Promise.all([
    accountList().then(l => l.filter(a => a.teams.includes(id))),
    plans().history(id), plans().notes(id), invites().pending(id),
  ]);
  const a = team.access;
  const hidden = <input type="hidden" name="team" value={id} />;
  const today = todayIn(); // an end date set by hand is today or later (changeStatus checks too)
  const problem = typeof fel === "string" && Object.hasOwn(P.statusProblems, fel) ? P.statusProblems[fel as keyof typeof P.statusProblems] : null;
  const sportName = t.sports[team.sport as keyof typeof t.sports]?.name ?? team.sport;

  return (
    <main className="admin wide">
      <PlatformTop t={t} op={op} current={null} title={team.name} />
      <p className="acc-note"><Link className="gate-go" href="/platform#pf-teams">{P.back}</Link></p>

      <dl className="pf-facts">
        <div><dt>{P.club}</dt><dd>{team.clubName ?? "–"}</dd></div>
        <div><dt>{P.sport}</dt><dd>{sportName}</dd></div>
        <div><dt>{P.created}</dt><dd>{f.day(team.createdAt)}</dd></div>
        <div><dt>{P.plays}</dt><dd>{team.plays}</dd></div>
        <div><dt>{P.lastActivity}</dt><dd>{f.when(team.lastActivity) || "–"}</dd></div>
      </dl>

      <section className="pf-sec" aria-labelledby="pf-status">
        <h2 id="pf-status">{P.statusNow}</h2>
        <dl className="pf-facts">
          <div><dt>{P.colStatus}</dt><dd>{P.statuses[a.status] ?? a.status}</dd></div>
          <div><dt>{P.colEnds}</dt><dd>{a.ends ? `${f.date(a.ends)} (${P.daysLeft(a.daysLeft ?? 0)})` : P.noEnd}</dd></div>
          <div><dt>{P.access}</dt><dd className={a.write ? undefined : "pf-off"}>{a.write ? P.full : P.readOnly}</dd></div>
        </dl>
      </section>

      <section className="pf-sec" aria-labelledby="pf-set">
        <h2 id="pf-set">{P.setStatus}</h2>
        {problem && <p className="msg" role="alert">{problem}</p>}
        <div className="pf-actions">
          <form action={changeStatus} className="pf-act">
            {hidden}<input type="hidden" name="do" value="extend" />
            <span className="pf-act-h">{P.extendTrial}</span>
            <div className="code-row">
              {EXTEND_DAYS.map(n => <button key={n} className="btn ghost sm" type="submit" name="days" value={n}>{P.plusDays(n)}</button>)}
            </div>
          </form>
          <form action={changeStatus} className="pf-act">
            {hidden}<input type="hidden" name="do" value="trial-date" />
            <label className="pf-act-h" htmlFor="d-trial">{P.trialTo}</label>
            <div className="code-row"><input id="d-trial" name="date" type="date" min={today} className="field" required /><button className="btn ghost sm" type="submit">{P.save}</button></div>
          </form>
          <form action={changeStatus} className="pf-act">
            {hidden}<input type="hidden" name="do" value="paid" />
            <label className="pf-act-h" htmlFor="d-paid">{P.paidTo}</label>
            <div className="code-row"><input id="d-paid" name="date" type="date" min={today} className="field" required /><button className="btn ghost sm" type="submit">{P.save}</button></div>
          </form>
          <form action={changeStatus} className="pf-act">
            {hidden}<input type="hidden" name="do" value="due" />
            <span className="pf-act-h">{P.markDueNote(GRACE_DAYS)}</span>
            <div><button className="btn ghost sm" type="submit">{P.markDue}</button></div>
          </form>
          <form action={changeStatus} className="pf-act">
            {hidden}<input type="hidden" name="do" value="cancel" />
            <label className="pf-act-h" htmlFor="d-cancel">{P.cancelTo}</label>
            <div className="code-row"><input id="d-cancel" name="date" type="date" min={today} className="field" required /><button className="btn ghost sm" type="submit">{P.save}</button></div>
          </form>
          <form action={changeStatus} className="pf-act">
            {hidden}<input type="hidden" name="do" value="free" />
            <label className="pf-act-h" htmlFor="d-free">{P.freeTo}</label>
            <div className="code-row"><input id="d-free" name="date" type="date" min={today} className="field" /><button className="btn ghost sm" type="submit">{P.save}</button></div>
          </form>
          <form action={changeStatus} className="pf-act">
            {hidden}<input type="hidden" name="do" value="end" />
            <span className="pf-act-h">{P.endNote}</span>
            <div><button className="btn ghost sm danger" type="submit">{P.end}</button></div>
          </form>
        </div>
      </section>

      <section className="pf-sec" aria-labelledby="pf-history">
        <h2 id="pf-history">{P.history}</h2>
        {history.length === 0 ? <p className="gate-alt">{P.nothing}</p> : (
          <div className="plog-wrap">
            <table className="plog">
              <thead><tr><th>{P.colWhen}</th><th>{P.colStatus}</th><th>{P.colEnds}</th><th>{P.colWhat}</th><th>{P.colBy}</th></tr></thead>
              <tbody>{history.map(h => (
                <tr key={h.id}>
                  <td>{f.when(h.at)}</td><td>{P.statuses[h.status] ?? h.status}</td><td>{h.ends ? f.date(h.ends) : P.noEnd}</td>
                  <td>{(h.reason && P.whats[h.reason]) ?? h.reason ?? ""}</td><td>{h.by?.toUpperCase() ?? ""}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>

      <section className="pf-sec" aria-labelledby="pf-people">
        <h2 id="pf-people">{P.people}</h2>
        {people.length === 0 ? <p className="gate-alt">{P.noPeople}</p> : (
          <div className="plog-wrap">
            <table className="plog">
              <thead><tr><th>{P.colName}</th><th>{P.colRole}</th><th>{P.colLastLogin}</th><th>{P.colTwoFactor}</th><th>{P.colState}</th><th /></tr></thead>
              <tbody>{people.map(p => (
                <tr key={p.name}>
                  <td className="pf-name">{p.name.toUpperCase()}</td>
                  <td>{t.roles[p.role as keyof typeof t.roles] ?? p.role}</td>
                  <td>{p.lastLogin ? f.when(p.lastLogin) : P.never}</td>
                  <td>{p.twoFactor ? P.yes : P.no}</td>
                  <td className={p.lockedAt ? "pf-off" : undefined}>{p.lockedAt ? P.locked : P.active}</td>
                  <td><Link href={`/platform/konton?q=${encodeURIComponent(p.name)}`}>{P.accounts}</Link></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <p className="acc-note">{P.invitePending(pending.length)}</p>
      </section>

      <section className="pf-sec" aria-labelledby="pf-invite">
        <h2 id="pf-invite">{P.invite}</h2>
        <p className="acc-note">{P.inviteNote}</p>
        <InviteLink team={id} />
      </section>

      <section className="pf-sec" aria-labelledby="pf-notes">
        <h2 id="pf-notes">{P.notes}</h2>
        <p className="acc-note">{P.notesNote}</p>
        <form action={addNote} className="acc-form">
          {hidden}
          <textarea name="body" className="field" rows={3} maxLength={2000} required aria-label={P.notes} />
          <button className="btn ghost" type="submit">{P.addNote}</button>
        </form>
        {notes.length === 0 ? <p className="gate-alt">{P.noNotes}</p> : (
          <ul className="pf-notes">
            {notes.map(n => <li key={n.id}><span className="acc-note">{f.when(n.at)} · {n.by.toUpperCase()}</span><p>{n.body}</p></li>)}
          </ul>
        )}
      </section>
    </main>
  );
}
