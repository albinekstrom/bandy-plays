"use client";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { setLocale } from "@/lib/i18n/actions";
import { LOCALES } from "@/lib/i18n";
import { useLocale, useT } from "@/lib/i18n/client";

/* SV | EN: sets the `lang` cookie, then refreshes so the server renders the other language. */
export default function LangSwitch() {
  const current = useLocale();
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div className="seg-mini lang" role="group" aria-label={t.lang.label}>
      {LOCALES.map(l => (
        <button key={l} type="button" lang={l} aria-pressed={current === l} disabled={pending}
          onClick={() => { if (l !== current) start(async () => { await setLocale(l); router.refresh(); }); }}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
