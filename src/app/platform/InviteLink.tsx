"use client";
import { useActionState, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { createTeamInvite } from "./actions";

/* A coach invite for the team: the link is shown once, here, with a copy button. */
export default function InviteLink({ team }: { team: string }) {
  const t = useT();
  const [res, action, pending] = useActionState(createTeamInvite, null);
  const [copied, setCopied] = useState(false);
  return (
    <form action={action} className="acc-form">
      <input type="hidden" name="team" value={team} />
      {res?.url ? (
        <div className="code-row share-row">
          <input readOnly value={res.url} onFocus={e => e.currentTarget.select()} aria-label={t.platform.invite} />
          <button className="btn" type="button" onClick={() => { void navigator.clipboard?.writeText(res.url).then(() => setCopied(true)); }}>
            {copied ? t.platform.copied : t.platform.copy}
          </button>
        </div>
      ) : <button className="btn ghost" type="submit" disabled={pending}>{t.platform.inviteMake}</button>}
    </form>
  );
}
