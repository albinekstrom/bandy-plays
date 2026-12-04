"use client";
import { useT } from "@/lib/i18n/client";

/* "News from Lovtac": the marketing box (marketing.ts), unticked unless he has said yes
   (consent is given by ticking, never in advance). Sends marketing=on when ticked. */
export default function OptIn({ checked = false }: { checked?: boolean }) {
  const t = useT();
  return (
    <label className="optin">
      <input type="checkbox" name="marketing" defaultChecked={checked} />
      <span>{t.marketing.optIn}</span>
    </label>
  );
}
