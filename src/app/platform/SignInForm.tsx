"use client";
import { useActionState } from "react";
import { platformSignIn } from "./actions";
import { useT } from "@/lib/i18n/client";

/* codeAsked: false only in local dev without SUPER_ADMIN_TOTP (platform.ts codeAsked); then
   there is no code field. */
export default function SignInForm({ codeAsked }: { codeAsked: boolean }) {
  const t = useT();
  const [msg, action, pending] = useActionState(platformSignIn, null);
  return (
    <form action={action} className="gate-form">
      <label htmlFor="name">{t.platform.name}</label>
      <input id="name" name="name" className="field field-name" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus required />
      <label htmlFor="pass">{t.platform.password}</label>
      <input id="pass" name="pass" type="password" className="field" autoComplete="current-password" required />
      {codeAsked && <>
        <label htmlFor="code">{t.platform.code}</label>
        <input id="code" name="code" className="field" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
      </>}
      <button className="btn big" type="submit" disabled={pending}>{t.platform.signIn}</button>
      <p className="msg" role="status" aria-live="polite">{msg}</p>
    </form>
  );
}
