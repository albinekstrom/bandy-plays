import type { Metadata } from "next";
import { leads } from "@/lib/leads";
import { codeAsked, currentOperator } from "@/lib/platform";
import { platformLog } from "@/lib/platformlog";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import Gate from "@/components/Gate";
import EmptyState from "@/components/EmptyState";
import SignInForm from "./SignInForm";
import { markHandled, platformSignOut } from "./actions";

/* The service owner's page. Without a platform session: only the sign-in form. Not linked
   from anywhere; noindex and no-store also come from next.config.ts. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.platform.title} · ${t.app.name}`, robots: { index: false, follow: false } };
}

export default async function Platform() {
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
  const [list, log] = await Promise.all([leads().list(), platformLog().recent(50)]);
  const tag = intlTag(await locale());
  const when = new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Stockholm" });
  const day = new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeZone: "Europe/Stockholm" });
  const detail = (d: Record<string, unknown> | null) =>
    !d ? "" : d.ok === true ? t.platform.ok : d.ok === false ? t.platform.fail(t.platform.reasons[String(d.reason)] ?? String(d.reason ?? "")) : typeof d.id === "string" ? d.id : "";
  return (
    <main className="admin">
      <div className="platform-top">
        <div className="title"><h1>{t.platform.title}</h1><span className="acc-note">{t.platform.signedInAs(op.name.toUpperCase())}</span></div>
        <form action={platformSignOut}><button className="btn ghost" type="submit">{t.platform.signOut}</button></form>
      </div>
      <h2>{t.platform.leads(list.length)}</h2>
      {list.length === 0 && <EmptyState small title={t.platform.none} />}
      <ul className="lead-list">
        {list.map(l => (
          <li key={l.id} className={l.handledAt ? "lead handled" : "lead"}>
            <div className="lead-head">
              <strong>{l.name}</strong>
              <span>{l.club}, {l.team}</span>
              <time className="lead-date" dateTime={l.createdAt}>{when.format(new Date(l.createdAt))}</time>
            </div>
            <div className="lead-contact"><a href={`mailto:${l.email}`}>{l.email}</a>{l.phone && <span>{l.phone}</span>}</div>
            {l.message && <p className="lead-msg">{l.message}</p>}
            {l.handledAt
              ? <div className="gate-alt">{t.platform.handledAt(day.format(new Date(l.handledAt)))}</div>
              : <form action={markHandled}><input type="hidden" name="id" value={l.id} /><button className="btn ghost" type="submit">{t.platform.markHandled}</button></form>}
          </li>
        ))}
      </ul>
      <h2>{t.platform.log}</h2>
      {log.length === 0 ? <p className="gate-alt">{t.platform.logNone}</p> : (
        <div className="plog-wrap">
          <table className="plog">
            <thead><tr><th>{t.platform.logWhen}</th><th>{t.platform.logEvent}</th><th>{t.platform.logName}</th><th>{t.platform.logDetail}</th><th>{t.platform.logIp}</th></tr></thead>
            <tbody>
              {log.map(e => (
                <tr key={e.id} className={e.detail?.ok === false ? "bad" : undefined}>
                  <td><time dateTime={e.at}>{when.format(new Date(e.at))}</time></td>
                  <td>{t.platform.events[e.event] ?? e.event}</td>
                  <td>{e.name === "other" ? t.platform.otherName : e.name?.toUpperCase() ?? "–"}</td>
                  <td>{detail(e.detail)}</td>
                  <td className="plog-ip">{e.ipHash?.slice(0, 8) ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
