"use client";
import { useActionState } from "react";
import { useT } from "@/lib/i18n/client";
import { sendClubVerification, setClubDomain } from "../actions";

/* "Verify through the club's official address": the address, and the answer under it. */
export function VerifyForm({ id }: { id: string }) {
  const t = useT();
  const [msg, action, pending] = useActionState(sendClubVerification, null);
  return (
    <form action={action} className="pf-act">
      <input type="hidden" name="id" value={id} />
      <label className="pf-act-h" htmlFor={`v-${id}`}>{t.platform.verifyEmail}</label>
      <div className="code-row">
        <input id={`v-${id}`} name="email" type="email" className="field" required maxLength={254} autoCapitalize="none" spellCheck={false} />
        <button className="btn ghost sm" type="submit" disabled={pending}>{t.platform.verifySend}</button>
      </div>
      <span className="acc-note">{t.platform.verifyNote}</span>
      {msg && <p className="msg" role="status">{msg}</p>}
    </form>
  );
}

/* The club's official domain (a signal for its requests). */
export function DomainForm({ club, domain }: { club: string; domain: string | null }) {
  const t = useT();
  const [msg, action, pending] = useActionState(setClubDomain, null);
  return (
    <form action={action} className="code-row pf-domain">
      <input type="hidden" name="club" value={club} />
      <input name="domain" className="field" defaultValue={domain ?? ""} placeholder="surtebk.se" maxLength={253} aria-label={t.platform.domain} autoCapitalize="none" spellCheck={false} />
      <button className="btn ghost sm" type="submit" disabled={pending}>{t.platform.save}</button>
      {msg && <p className="msg" role="status">{msg}</p>}
    </form>
  );
}
