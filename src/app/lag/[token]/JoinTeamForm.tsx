"use client";
import { useActionState } from "react";
import { joinTeam } from "@/app/login/actions";
import { useT } from "@/lib/i18n/client";

export default function JoinTeamForm({ token }: { token: string }) {
  const t = useT();
  const [msg, action, pending] = useActionState(joinTeam, null);
  return (
    <form action={action} className="gate-form">
      <input type="hidden" name="token" value={token} />
      <button className="btn" type="submit" disabled={pending} autoFocus>{t.team.join}</button>
      <p className="msg" role="status" aria-live="polite">{msg}</p>
    </form>
  );
}
