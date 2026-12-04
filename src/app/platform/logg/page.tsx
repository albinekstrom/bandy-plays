import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { currentOperator } from "@/lib/platform";
import { platformLog, LOG_EVENTS, type LogEntry } from "@/lib/platformlog";
import { normalStatus } from "@/lib/access";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import type { Dict } from "@/lib/i18n/sv";
import PlatformTop from "../PlatformTop";
import { formats } from "../data";
import { logFilter, logQuery, PAGE_SIZE } from "./filter";

/* The audit log (operator only, else 404): filter by event, name and dates, a page at a
   time, and the same selection as CSV (/platform/logg/csv). */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.platform.log} · ${t.platform.title}`, robots: { index: false, follow: false } };
}

/** The detail column: a sign-in's outcome, else what an action was about. */
function detailText(t: Dict, e: LogEntry) {
  const d = e.detail;
  if (!d) return "";
  if (d.ok === true) return t.platform.ok;
  if (d.ok === false) return t.platform.fail(t.platform.reasons[String(d.reason)] ?? String(d.reason ?? ""));
  const parts: string[] = [];
  if (typeof d.account === "string") parts.push(d.account.toUpperCase());
  if (typeof d.name === "string") parts.push(d.name);
  if (typeof d.team === "string" && typeof d.name !== "string") parts.push(d.team.slice(0, 8));
  if (typeof d.type === "string") parts.push(t.platform.whats[d.type] ?? d.type); // a Stripe event
  if (typeof d.status === "string") parts.push(t.platform.statuses[normalStatus(d.status)]);
  if (typeof d.ends === "string") parts.push(d.ends);
  if (typeof d.id === "string") parts.push(d.id.slice(0, 8));
  return parts.join(" · ");
}

export default async function Log({ searchParams }: PageProps<"/platform/logg">) {
  const op = await currentOperator();
  if (!op) notFound();
  const t = await getT();
  const P = t.platform;
  const f = formats(intlTag(await locale()));
  const { form, filter, page } = logFilter(await searchParams);
  const rows = await platformLog().query(filter, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE);
  const more = rows.length > PAGE_SIZE;
  const list = rows.slice(0, PAGE_SIZE);
  return (
    <main className="admin wide">
      <PlatformTop t={t} op={op} current="log" />
      <form className="pf-filter" action="/platform/logg" method="get">
        <label>{P.filterEvent}
          <select name="event" className="field" defaultValue={form.event}>
            <option value="">{P.allEvents}</option>
            {LOG_EVENTS.map(e => <option key={e} value={e}>{P.events[e] ?? e}</option>)}
          </select>
        </label>
        <label>{P.filterName}<input name="name" className="field" defaultValue={form.name} maxLength={40} autoCapitalize="none" /></label>
        <label>{P.filterFrom}<input name="from" type="date" className="field" defaultValue={form.from} /></label>
        <label>{P.filterTo}<input name="to" type="date" className="field" defaultValue={form.to} /></label>
        <button className="btn ghost" type="submit">{P.filter}</button>
        {/* a plain link: the browser downloads the file */}
        <a className="btn ghost" href={`/platform/logg/csv${logQuery(form)}`} download>{P.csv}</a>
      </form>
      {list.length === 0 ? <p className="gate-alt">{P.logNone}</p> : (
        <div className="plog-wrap">
          <table className="plog">
            <thead><tr><th>{P.logWhen}</th><th>{P.logEvent}</th><th>{P.logName}</th><th>{P.logDetail}</th><th>{P.logIp}</th></tr></thead>
            <tbody>
              {list.map(e => (
                <tr key={e.id} className={e.detail?.ok === false ? "bad" : undefined}>
                  <td><time dateTime={e.at}>{f.when(e.at)}</time></td>
                  <td>{P.events[e.event] ?? e.event}</td>
                  <td>{e.name === "other" ? P.otherName : e.name?.toUpperCase() ?? "–"}</td>
                  <td>{detailText(t, e)}</td>
                  <td className="plog-ip">{e.ipHash?.slice(0, 8) ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav className="pf-pages" aria-label={P.page(page)}>
        {page > 1 ? <Link className="btn ghost sm" href={`/platform/logg${logQuery(form, page - 1)}`}>{P.newer}</Link> : <span />}
        <span className="acc-note">{P.page(page)}</span>
        {more ? <Link className="btn ghost sm" href={`/platform/logg${logQuery(form, page + 1)}`}>{P.older}</Link> : <span />}
      </nav>
    </main>
  );
}
