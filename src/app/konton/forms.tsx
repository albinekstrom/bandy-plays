"use client";
import { useActionState, useState } from "react";
import { randomTeamCode, MIN_TEAM_CODE } from "@/lib/teamcode";
import { MIN_PASSWORD } from "@/lib/password";
import { useT } from "@/lib/i18n/client";
import { addUser, changePassword, changeTeamCode, resetPassword, removeUser, removeMyAccount } from "./actions";

export function AddUserForm() {
  const t = useT();
  const [res, action, pending] = useActionState(addUser, null);
  return (
    <form action={action} className="acc-form" key={res?.ok ? res.msg : "add"}>
      <label>{t.accounts.name}<input name="name" className="field field-name" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" pattern="[A-Za-zÅÄÖåäö]{2,20}" required /></label>
      <label>{t.accounts.passwordMin(MIN_PASSWORD)}<input name="pass" type="password" className="field" autoComplete="new-password" minLength={MIN_PASSWORD} required /></label>
      <label>{t.accounts.passwordAgain}<input name="pass2" type="password" className="field" autoComplete="new-password" minLength={MIN_PASSWORD} required /></label>
      <label>{t.accounts.level}
        <select name="role" className="field" defaultValue="player">
          <option value="player">{t.accounts.levelPlayer}</option>
          <option value="admin">{t.accounts.levelAdmin}</option>
        </select>
      </label>
      <button className="btn" type="submit" disabled={pending}>{t.accounts.create}</button>
      {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
    </form>
  );
}

export function ChangePasswordForm() {
  const t = useT();
  const [res, action, pending] = useActionState(changePassword, null);
  return (
    <form action={action} className="acc-form" key={res?.ok ? res.msg : "pw"}>
      <label>{t.accounts.currentPassword}<input name="old" type="password" className="field" autoComplete="current-password" required /></label>
      <label>{t.accounts.newPassword(MIN_PASSWORD)}<input name="pass" type="password" className="field" autoComplete="new-password" minLength={MIN_PASSWORD} required /></label>
      <label>{t.accounts.newPasswordAgain}<input name="pass2" type="password" className="field" autoComplete="new-password" minLength={MIN_PASSWORD} required /></label>
      <button className="btn" type="submit" disabled={pending}>{t.accounts.change}</button>
      {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
    </form>
  );
}

export function TeamCodeForm({ suggestion }: { suggestion: string }) {
  const t = useT();
  const [res, action, pending] = useActionState(changeTeamCode, null);
  const [code, setCode] = useState(suggestion);
  const [copied, setCopied] = useState(false);
  const saved = res?.ok ? res.code : undefined;
  return (
    <form action={action} className="acc-form" onSubmit={() => setCopied(false)}>
      <label>{t.accounts.newTeamCode(MIN_TEAM_CODE)}
        <span className="code-row">
          <input name="code" className="field code-field" value={code} onChange={e => setCode(e.target.value.toUpperCase())}
            autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} minLength={MIN_TEAM_CODE} maxLength={40} required />
          <button className="btn ghost" type="button" onClick={() => setCode(randomTeamCode())}>{t.accounts.randomize}</button>
        </span>
      </label>
      <button className="btn" type="submit" disabled={pending || code.trim().length < MIN_TEAM_CODE}>{t.accounts.saveTeamCode}</button>
      {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
      {saved && (
        <p className="code-saved">
          <b>{saved}</b>
          <button className="btn ghost sm" type="button" onClick={async () => {
            try { await navigator.clipboard.writeText(saved); setCopied(true); } catch { /* select it by hand */ }
          }}>{copied ? t.common.copied : t.common.copy}</button>
        </p>
      )}
    </form>
  );
}

/* Admin, per player: a new password, or remove the account (second click confirms). */
export function PlayerTools({ name }: { name: string }) {
  const t = useT();
  const [reset, resetAction, resetting] = useActionState(resetPassword, null);
  const [removed, removeAction, removing] = useActionState(removeUser, null);
  const [armed, setArmed] = useState(false);
  const shown = name.toUpperCase();
  return (
    <details className="acc-more">
      <summary>{t.accounts.manage(shown)}</summary>
      <form action={resetAction} className="acc-form" key={reset?.ok ? reset.msg : "reset"}>
        <input type="hidden" name="name" value={name} />
        <label>{t.accounts.newPasswordFor(shown, MIN_PASSWORD)}<input name="pass" type="password" className="field" autoComplete="new-password" minLength={MIN_PASSWORD} required /></label>
        <label>{t.accounts.newPasswordAgain}<input name="pass2" type="password" className="field" autoComplete="new-password" minLength={MIN_PASSWORD} required /></label>
        <button className="btn ghost" type="submit" disabled={resetting}>{t.accounts.setPassword}</button>
        {reset && <p className={"msg" + (reset.ok ? " ok" : "")} role="status">{reset.msg}</p>}
      </form>
      <form action={removeAction} className="acc-form">
        <input type="hidden" name="name" value={name} />
        {armed
          ? <span className="code-row">
              <button className="btn danger" type="submit" disabled={removing}>{t.accounts.confirmRemove(shown)}</button>
              <button className="btn ghost" type="button" onClick={() => setArmed(false)}>{t.common.cancel}</button>
            </span>
          : <button className="btn ghost" type="button" onClick={() => setArmed(true)}>{t.accounts.removeAccount}</button>}
        {removed && <p className={"msg" + (removed.ok ? " ok" : "")} role="status">{removed.msg}</p>}
      </form>
    </details>
  );
}

export function RemoveMyAccountForm({ lastAdmin }: { lastAdmin: boolean }) {
  const t = useT();
  const [res, action, pending] = useActionState(removeMyAccount, null);
  if (lastAdmin) return <p className="acc-note">{t.accounts.lastAdminNote}</p>;
  return (
    <form action={action} className="acc-form">
      <label>{t.accounts.yourPassword}<input name="old" type="password" className="field" autoComplete="current-password" required /></label>
      <button className="btn danger" type="submit" disabled={pending}>{t.accounts.removeMine}</button>
      {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
    </form>
  );
}
