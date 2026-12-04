import type { Metadata } from "next";
import Link from "next/link";
import { getT } from "@/lib/i18n/server";
import Rich from "@/components/Rich";
import Gate from "@/components/Gate";
import LeadForm from "./LeadForm";

/* Public: ask to get Lovtac for a team (free; Premium is bought on /premium). Reads no user data. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.leads.title} · ${t.app.name}`, robots: { index: false, follow: false }, referrer: "same-origin" };
}

export default async function TrialPage() {
  const t = await getT();
  return (
    // the consent line under the form links the legal pages
    <Gate brand={t.app.name} foot={false}>
      <div className="gate-head">
        <Link className="back" href="/demo">{t.leads.back}</Link>
        <h1>{t.leads.title}</h1>
        <p className="gate-lead">{t.leads.intro}</p>
      </div>
      <LeadForm />
      <p className="gate-alt"><Rich text={t.leads.consent} /></p>
    </Gate>
  );
}
