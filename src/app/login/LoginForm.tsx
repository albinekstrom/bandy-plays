"use client";
import { useActionState, useState } from "react";
import { login } from "./actions";
import { useT } from "@/lib/i18n/client";
import ClubFields, { EmailField } from "./ClubFields";

/* Klubb + Namn + Lösenord, or (switched) E-post + Lösenord. */
export default function LoginForm({ clubs, club }: { clubs: string[]; club: string }) {
  const t = useT();
  const [msg, action, pending] = useActionState(login, null);
  const [email, setEmail] = useState(false);
  return (
    <form action={action} className="gate-form">
      <input type="hidden" name="by" value={email ? "email" : "club"} />
      {email ? <EmailField /> : <ClubFields clubs={clubs} club={club} />}
      <label htmlFor="pass">{t.auth.password}</label>
      <input id="pass" name="pass" type="password" className="field" autoComplete="current-password" required />
      <button className="btn big" type="submit" disabled={pending}>{t.auth.loginTitle}</button>
      <p className="msg" role="status" aria-live="polite">{msg}</p>
      <button className="btn ghost sm" type="button" onClick={() => setEmail(e => !e)}>{email ? t.auth.withClub : t.auth.withEmail}</button>
    </form>
  );
}
