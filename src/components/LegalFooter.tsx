"use client";
import Link from "next/link";
import { useT } from "@/lib/i18n/client";

/* The quiet footer on public pages: privacy policy and terms, as a list (with an extra item
   first where it helps, e.g. "Gjort i Lovtac"). Sign-up points (invite, trial request) show a
   consent line with the same links instead. */
export default function LegalFooter({ extra }: { extra?: React.ReactNode }) {
  const t = useT();
  return (
    <footer className="legal-foot">
      <ul>
        {extra && <li>{extra}</li>}
        <li><Link href="/integritet">{t.legal.privacy.title}</Link></li>
        <li><Link href="/villkor">{t.legal.terms.title}</Link></li>
      </ul>
    </footer>
  );
}
