"use client";
import { useActionState, useState } from "react";
import { verifyCode } from "../actions";
import { useT } from "@/lib/i18n/client";

/* The code from the app, or (switched) a backup code. The server tells them apart. */
export default function CodeForm() {
  const t = useT();
  const [msg, action, pending] = useActionState(verifyCode, null);
  const [backup, setBackup] = useState(false);
  return (
    <form action={action} className="gate-form">
      <label htmlFor="code">{backup ? t.auth.backupCode : t.auth.code}</label>
      <div className="row">
        {backup
          ? <input key="backup" id="code" name="code" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={20} autoFocus required />
          : <input key="totp" id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} autoFocus required />}
        <button className="btn" type="submit" disabled={pending} aria-label={t.auth.codeAria}>→</button>
      </div>
      <p className="msg" role="status" aria-live="polite">{msg}</p>
      <button className="btn ghost sm" type="button" onClick={() => setBackup(b => !b)}>{backup ? t.auth.useApp : t.auth.useBackup}</button>
    </form>
  );
}
