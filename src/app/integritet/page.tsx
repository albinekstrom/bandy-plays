import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.legal.privacy.title} · ${t.app.name}` };
}

/* DRAFT text (src/lib/i18n): not legal advice; must be reviewed before anyone outside the
   owner's own team signs up. */
export default function PrivacyPage() {
  return <LegalPage doc="privacy" />;
}
