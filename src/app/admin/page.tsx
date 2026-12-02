import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { leads } from "@/lib/leads";
import { isSuperAdmin } from "@/lib/superadmin";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import EmptyState from "@/components/EmptyState";
import { markHandled } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.admin.title} · ${t.app.name}`, robots: { index: false, follow: false } };
}

export default async function AdminPage() {
  if (!(await isSuperAdmin())) notFound();
  const t = await getT();
  const list = await leads().list();
  const tag = intlTag(await locale());
  const when = new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Stockholm" });
  const day = new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeZone: "Europe/Stockholm" });
  return (
    <main className="admin">
      <div className="title"><Link className="back" href="/">{t.editor.myPlays}</Link><h1>{t.admin.title}</h1></div>
      <h2>{t.admin.leads(list.length)}</h2>
      {list.length === 0 && <EmptyState small title={t.admin.none} />}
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
              ? <div className="gate-alt">{t.admin.handledAt(day.format(new Date(l.handledAt)))}</div>
              : <form action={markHandled}><input type="hidden" name="id" value={l.id} /><button className="btn ghost" type="submit">{t.admin.markHandled}</button></form>}
          </li>
        ))}
      </ul>
    </main>
  );
}
