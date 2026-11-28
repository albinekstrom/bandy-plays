import { Fragment } from "react";
import Link from "next/link";
import Rich from "./Rich";
import { getT } from "@/lib/i18n/server";

/* A legal page from the dictionaries (legal.privacy / legal.terms). DRAFT: written as a
   starting point, not legal advice. Must be reviewed (ideally by a lawyer) before anyone
   outside the owner's own team signs up. Fill in the [bracketed] placeholders. */
export default async function LegalPage({ doc }: { doc: "privacy" | "terms" }) {
  const t = await getT();
  const page = t.legal[doc];
  return (
    <main className="legal">
      <div className="title"><span className="kicker">{t.legal.draftKicker}</span><h1>{page.title}</h1></div>
      <p className="legal-draft" role="note">{t.legal.draftNote}</p>
      {page.sections.map(s => (
        <Fragment key={s.h}>
          <h2>{s.h}</h2>
          {s.p?.map((p, i) => <p key={i}><Rich text={p} /></p>)}
          {s.list && <ul>{s.list.map((li, i) => <li key={i}><Rich text={li} /></li>)}</ul>}
          {s.after?.map((p, i) => <p key={i}><Rich text={p} /></p>)}
        </Fragment>
      ))}
      <p className="gate-alt"><Rich text={page.other} /> · <Link href="/login">{t.legal.toLogin}</Link></p>
    </main>
  );
}
