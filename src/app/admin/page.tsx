import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { leads } from "@/lib/leads";
import { isSuperAdmin } from "@/lib/superadmin";
import { getT } from "@/lib/i18n/server";
import { markHandled } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.admin.title} · ${t.app.name}`, robots: { index: false, follow: false } };
}

export default async function AdminPage() {
  if (!(await isSuperAdmin())) notFound();
  const t = await getT();
  const list = await leads().list();
  return (
    <main className="admin">
      <div className="title"><span className="kicker">{t.app.name}</span><h1>{t.admin.title}</h1></div>
      <h2>{t.admin.leads(list.length)}</h2>
      {list.length === 0 && <p className="gate-alt">{t.admin.none}</p>}
      <ul className="lead-list">
        {list.map(l => (
          <li key={l.id} className={l.handledAt ? "lead handled" : "lead"}>
            <div className="lead-head"><strong>{l.name}</strong> · {l.club} · {l.team}<span className="lead-date">{l.createdAt.slice(0, 16).replace("T", " ")}</span></div>
            <div><a href={`mailto:${l.email}`}>{l.email}</a>{l.phone && <> · {l.phone}</>}</div>
            {l.message && <p className="lead-msg">{l.message}</p>}
            {l.handledAt
              ? <div className="gate-alt">{t.admin.handledAt(l.handledAt.slice(0, 10))}</div>
              : <form action={markHandled}><input type="hidden" name="id" value={l.id} /><button className="btn" type="submit">{t.admin.markHandled}</button></form>}
          </li>
        ))}
      </ul>
    </main>
  );
}
