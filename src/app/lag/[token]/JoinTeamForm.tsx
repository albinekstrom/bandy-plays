"use client";
import { useActionState } from "react";
import { joinTeam } from "@/app/login/actions";
import { useT } from "@/lib/i18n/client";
import Icon from "@/components/Icon";

export default function JoinTeamForm({ token }: { token: string }) {
  const t = useT();
  const [msg, action, pending] = useActionState(joinTeam, null);
  return (
    <form action={action} className="gate-form">
      <input type="hidden" name="token" value={token} />
      <button className="btn big" type="submit" disabled={pending} autoFocus><Icon name="door" size={22} />{t.team.join}</button>
      <p className="gate-alt">{t.team.nameLater}</p>
      <p className="msg" role="status" aria-live="polite">{msg}</p>
    </form>
  );
}
