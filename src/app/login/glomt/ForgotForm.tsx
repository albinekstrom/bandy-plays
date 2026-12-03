"use client";
import { useActionState, useState } from "react";
import { forgotPassword } from "../actions";
import { useT } from "@/lib/i18n/client";
import ClubFields, { EmailField } from "../ClubFields";

/* Klubb + Namn, or (switched) E-post; one answer: the same whether or not the account exists. */
export default function ForgotForm({ clubs, club }: { clubs: string[]; club: string }) {
  const t = useT();
  const [res, action, pending] = useActionState(forgotPassword, null);
  const [email, setEmail] = useState(false);
  if (res?.ok) return <p className="gate-lead" role="status">{res.msg}</p>;
  return (
    <form action={action} className="gate-form">
      <input type="hidden" name="by" value={email ? "email" : "club"} />
      {email ? <EmailField /> : <ClubFields clubs={clubs} club={club} />}
      <button className="btn big" type="submit" disabled={pending}>{t.auth.forgotSend}</button>
      <p className="msg" role="status" aria-live="polite">{res?.msg}</p>
      <button className="btn ghost sm" type="button" onClick={() => setEmail(e => !e)}>{email ? t.auth.useClub : t.auth.useEmail}</button>
    </form>
  );
}
