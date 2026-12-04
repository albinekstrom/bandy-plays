"use client";
import { useActionState } from "react";
import { useT } from "@/lib/i18n/client";
import { choose, manage } from "./actions";

/* A tier's button (to Stripe Checkout, or a switch of the running subscription) or Hantera
   abonnemang (the Billing Portal); off when payments aren't set up. The answer is said under it. */
export default function PremiumButton({ tier, label, primary = false, off = false }: { tier: string | null; label: string; primary?: boolean; off?: boolean }) {
  const t = useT();
  const [msg, action, pending] = useActionState(async () => (tier ? choose(tier) : manage()), null);
  return (
    <form action={action} className="prem-act">
      <button className={"btn" + (primary ? "" : " ghost")} type="submit" disabled={off || pending}>{label}</button>
      {msg && <p className={"msg" + (msg === t.premium.switched ? " ok" : "")} role="status">{msg}</p>}
    </form>
  );
}
