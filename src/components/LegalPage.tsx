import { Fragment } from "react";
import Link from "next/link";
import { currentUser } from "@/lib/auth";
import Rich from "./Rich";
import LegalFooter from "./LegalFooter";
import { getT } from "@/lib/i18n/server";

/* A legal page from the dictionaries (legal.privacy / legal.terms). Kept to the minimum
   Swedish/EU law asks for; written without a lawyer's review, so have one read it before
   relying on it. */
export default async function LegalPage({ doc }: { doc: "privacy" | "terms" }) {
  const t = await getT();
  const page = t.legal[doc];
  const me = await currentUser(); // back to the plays, or to the login for a visitor
  return (
    <main className="legal">
      <div className="title">
        {me ? <Link className="back" href="/">{me.role === "team" ? t.editor.teamPlays : t.editor.myPlays}</Link>
          : <Link className="back" href="/login">{t.legal.toLogin}</Link>}
        <h1>{page.title}</h1>
      </div>
      {page.sections.map(s => (
        <Fragment key={s.h}>
          <h2>{s.h}</h2>
          {s.p?.map((p, i) => <p key={i}><Rich text={p} /></p>)}
          {s.list && <ul>{s.list.map((li, i) => <li key={i}><Rich text={li} /></li>)}</ul>}
          {s.after?.map((p, i) => <p key={i}><Rich text={p} /></p>)}
        </Fragment>
      ))}
      <LegalFooter />
    </main>
  );
}
