"use client";
import { useActionState } from "react";
import { forgotPassword } from "../actions";
import { useT } from "@/lib/i18n/client";

/* One field, one answer: the same whether or not the account exists. */
export default function ForgotForm() {
  const t = useT();
  const [res, action, pending] = useActionState(forgotPassword, null);
  if (res?.ok) return <p className="gate-lead" role="status">{res.msg}</p>;
  return (
    <form action={action} className="gate-form">
      <label htmlFor="who">{t.auth.forgotField}</label>
      <input id="who" name="who" className="field" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={254} autoFocus required />
      <button className="btn big" type="submit" disabled={pending}>{t.auth.forgotSend}</button>
      <p className="msg" role="status" aria-live="polite">{res?.msg}</p>
    </form>
  );
}
