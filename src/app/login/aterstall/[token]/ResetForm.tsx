"use client";
import { useActionState } from "react";
import { resetPassword } from "../../actions";
import { MIN_PASSWORD } from "@/lib/password";
import { useT } from "@/lib/i18n/client";

/* A new password, twice; and his code (app or backup) when his own two-factor is on. */
export default function ResetForm({ token, name, code }: { token: string; name: string; code: boolean }) {
  const t = useT();
  const [msg, action, pending] = useActionState(resetPassword, null);
  return (
    <form action={action} className="gate-form">
      <input type="hidden" name="token" value={token} />
      {/* for password managers: the account the new password belongs to */}
      <input type="hidden" name="name" value={name} autoComplete="username" />
      <label htmlFor="pass">{t.accounts.newPassword(MIN_PASSWORD)}</label>
      <input id="pass" name="pass" type="password" className="field" autoComplete="new-password" minLength={MIN_PASSWORD} autoFocus required />
      <label htmlFor="pass2">{t.accounts.newPasswordAgain}</label>
      <input id="pass2" name="pass2" type="password" className="field" autoComplete="new-password" minLength={MIN_PASSWORD} required />
      {code && <>
        <label htmlFor="code">{t.twoFactor.codeOrBackup}</label>
        <input id="code" name="code" className="field" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={20} required />
      </>}
      <button className="btn big" type="submit" disabled={pending}>{t.auth.resetSave}</button>
      <p className="msg" role="status" aria-live="polite">{msg}</p>
    </form>
  );
}
