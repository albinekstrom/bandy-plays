"use client";
import { useActionState } from "react";
import { acceptInvite } from "@/app/login/actions";
import { MIN_PASSWORD } from "@/lib/password";
import { MAX_DISPLAY } from "@/lib/coachNames";
import { useT } from "@/lib/i18n/client";
import OptIn from "@/components/OptIn";

export default function InviteForm({ token }: { token: string }) {
  const t = useT();
  const [msg, action, pending] = useActionState(acceptInvite, null);
  return (
    <form action={action} className="gate-form">
      <input type="hidden" name="token" value={token} />
      <label htmlFor="name">{t.invite.name}</label>
      <input id="name" name="name" className="field" autoComplete="name" autoCapitalize="words" autoCorrect="off" spellCheck={false}
        minLength={2} maxLength={MAX_DISPLAY} title={t.errors.displayRule(MAX_DISPLAY)} autoFocus required />
      <label htmlFor="pass">{t.invite.passwordMin(MIN_PASSWORD)}</label>
      <input id="pass" name="pass" type="password" className="field" autoComplete="new-password" minLength={MIN_PASSWORD} required />
      <label htmlFor="pass2">{t.invite.passwordAgain}</label>
      <input id="pass2" name="pass2" type="password" className="field" autoComplete="new-password" minLength={MIN_PASSWORD} required />
      <label htmlFor="email">{t.invite.email}</label>
      <input id="email" name="email" type="email" className="field" autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254} required />
      <OptIn />
      <button className="btn big" type="submit" disabled={pending}>{t.invite.create}</button>
      <p className="msg" role="status" aria-live="polite">{msg}</p>
    </form>
  );
}
