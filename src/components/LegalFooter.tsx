"use client";
import Link from "next/link";
import { useT } from "@/lib/i18n/client";

/* The quiet footer on public pages: privacy policy and terms, as a two-item list. Sign-up
   points (invite, trial request) show a consent line with the same links instead. */
export default function LegalFooter() {
  const t = useT();
  return (
    <footer className="legal-foot">
      <ul>
        <li><Link href="/integritet">{t.legal.privacy.title}</Link></li>
        <li><Link href="/villkor">{t.legal.terms.title}</Link></li>
      </ul>
    </footer>
  );
}
