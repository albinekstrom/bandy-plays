"use client";
import { useActionState } from "react";
import { register } from "../login/actions";
import { MIN_PASSWORD } from "@/lib/password";
import { useT } from "@/lib/i18n/client";

export default function RegisterForm() {
  const t = useT();
  const [msg, action, pending] = useActionState(register, null);
  return (
    <form action={action} className="gate-form">
      <p className="gate-note">{t.auth.teamCodeNote}</p>
      <label htmlFor="code">{t.auth.teamCode}</label>
      <input id="code" name="code" className="field" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} required autoFocus />
      <label htmlFor="name">{t.auth.name}</label>
      <input id="name" name="name" className="field field-name" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} pattern="[A-Za-zÅÄÖåäö]{2,20}" required />
      <label htmlFor="pass">{t.auth.passwordMin(MIN_PASSWORD)}</label>
      <input id="pass" name="pass" type="password" className="field" autoComplete="new-password" minLength={MIN_PASSWORD} required />
      <label htmlFor="pass2">{t.auth.passwordAgain}</label>
      <div className="row">
        <input id="pass2" name="pass2" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} required />
        <button className="btn" type="submit" disabled={pending} aria-label={t.auth.createAria}>→</button>
      </div>
      <p className="msg" role="status" aria-live="polite">{msg}</p>
    </form>
  );
}
