"use client";
import { useActionState, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { createTeam } from "./actions";

/* A new team, in an existing club or a new one. On success the action goes to the team's page. */
export default function NewTeamForm({ clubs, sports }: { clubs: { id: string; name: string }[]; sports: { id: string; name: string }[] }) {
  const t = useT();
  const [msg, action, pending] = useActionState(createTeam, null);
  const [club, setClub] = useState("new");
  return (
    <form action={action} className="acc-form">
      <label>{t.platform.club}
        <select name="club" className="field" value={club} onChange={e => setClub(e.target.value)}>
          <option value="new">{t.platform.newClub}</option>
          {clubs.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      {club === "new" && <label>{t.platform.clubName}<input name="clubName" className="field" maxLength={60} required /></label>}
      <label>{t.platform.teamName}<input name="team" className="field" maxLength={60} required /></label>
      {sports.length > 1 && (
        <label>{t.platform.sport}
          <select name="sport" className="field" defaultValue={sports[0].id}>
            {sports.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      )}
      <button className="btn" type="submit" disabled={pending}>{t.platform.create}</button>
      {msg && <p className="msg" role="status">{msg}</p>}
    </form>
  );
}
