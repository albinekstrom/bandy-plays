"use client";
import { useActionState } from "react";
import { useT } from "@/lib/i18n/client";
import { resendAi } from "./actions";

/* /platform: send the failed AI meter events again (billing.ts); the answer is said under it. */
export default function ResendAi() {
  const t = useT();
  const [msg, action, pending] = useActionState(resendAi, null);
  return (
    <form action={action} className="prem-act">
      <button className="btn ghost" type="submit" disabled={pending}>{t.platform.aiResend}</button>
      {msg && <p className="msg" role="status">{msg}</p>}
    </form>
  );
}
