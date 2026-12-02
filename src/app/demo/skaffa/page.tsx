import type { Metadata } from "next";
import Link from "next/link";
import { getT } from "@/lib/i18n/server";
import Rich from "@/components/Rich";
import LangSwitch from "@/components/LangSwitch";
import LeadForm from "./LeadForm";

/* Public: ask for a 30-day trial. Reads no user data. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.leads.title} · ${t.app.name}`, robots: { index: false, follow: false }, referrer: "same-origin" };
}

export default async function TrialPage() {
  const t = await getT();
  return (
    <main className="gate">
      <div className="title"><Link className="back" href="/demo">{t.leads.back}</Link><h1>{t.leads.title}</h1></div>
      <p className="gate-alt lead-intro">{t.leads.intro}</p>
      <LeadForm />
      <p className="gate-alt"><Rich text={t.leads.consent} /></p>
      <LangSwitch />
    </main>
  );
}
