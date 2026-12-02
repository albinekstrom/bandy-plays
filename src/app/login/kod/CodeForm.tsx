"use client";
import { useActionState } from "react";
import { verifyCode } from "../actions";
import { useT } from "@/lib/i18n/client";
import Icon from "@/components/Icon";

export default function CodeForm() {
  const t = useT();
  const [msg, action, pending] = useActionState(verifyCode, null);
  return (
    <form action={action} className="gate-form">
      <label htmlFor="code">{t.auth.code}</label>
      <div className="row">
        <input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} autoFocus required
          aria-invalid={msg ? true : undefined} aria-describedby="code-msg" />
        <button className="btn icon-only" type="submit" disabled={pending} aria-label={t.auth.codeAria}><Icon name="right" size={24} /></button>
      </div>
      <p className="msg" id="code-msg" role="status" aria-live="polite">{msg}</p>
    </form>
  );
}
