"use client";
import { useActionState, useState } from "react";
import { MIN_PASSWORD } from "@/lib/password";
import { useT } from "@/lib/i18n/client";
import { changePassword, removeUser, setTeamName, teamLogin, createInvite } from "./actions";

const MAX_TEAM_NAME = 60; // as in lib/users (server-only)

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

/* Admin: remove an old player account (second click confirms). */
export function RemovePlayer({ name }: { name: string }) {
  const t = useT();
  const [removed, removeAction, removing] = useActionState(removeUser, null);
  const [armed, setArmed] = useState(false);
  const shown = name.toUpperCase();
  return (
    <form action={removeAction} className="acc-rm">
      <input type="hidden" name="name" value={name} />
      {armed
        ? <span className="code-row">
            <button className="btn danger sm" type="submit" disabled={removing}>{t.accounts.confirmRemove(shown)}</button>
            <button className="btn ghost sm" type="button" onClick={() => setArmed(false)}>{t.common.cancel}</button>
          </span>
        : <button className="btn ghost sm" type="button" onClick={() => setArmed(true)}>{t.accounts.removeAccount}</button>}
      {removed && <p className={"msg" + (removed.ok ? " ok" : "")} role="status">{removed.msg}</p>}
    </form>
  );
}

/* Admin: invite another trainer. The link is shown once, when it is made (only its hash is kept). */
export function InviteForm() {
  const t = useT();
  const [res, action, pending] = useActionState(createInvite, null);
  const [copied, setCopied] = useState(false);
  const url = res?.url;
  const copy = async () => { if (!url) return; try { await navigator.clipboard.writeText(url); setCopied(true); } catch { /* select it by hand */ } };
  const share = async () => {
    if (!url) return;
    if (!navigator.share) return copy();
    try { await navigator.share({ title: t.invite.title, url }); } catch { /* cancelled */ }
  };
  return (
    <form action={action} className="acc-form" onSubmit={() => setCopied(false)}>
      {!url && <button className="btn" type="submit" disabled={pending}>{t.invite.make}</button>}
      {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
      {/* once made: the link first, then the QR code, and a quiet way to make another */}
      {url && <>
        <span className="share-row">
          <input readOnly value={url} onFocus={e => e.currentTarget.select()} aria-label={t.invite.link} />
          <button className="btn" type="button" onClick={copy}>{copied ? t.common.copied : t.common.copy}</button>
        </span>
        <button className="btn ghost" type="button" onClick={share}>{t.invite.share}</button>
        {res?.qr && <div className="team-qr" role="img" aria-label={t.invite.qrAlt} dangerouslySetInnerHTML={{ __html: res.qr }} />}
        <button className="btn ghost sm" type="submit" disabled={pending}>{t.invite.another}</button>
      </>}
    </form>
  );
}

/* Admin: the team's name. */
export function TeamNameForm({ name }: { name: string }) {
  const t = useT();
  const [res, action, pending] = useActionState(setTeamName, null);
  return (
    <form action={action} className="acc-form">
      <label>{t.accounts.teamNameLabel}
        <span className="code-row">
          <input name="name" className="field" defaultValue={name} maxLength={MAX_TEAM_NAME} required autoComplete="off" />
          <button className="btn" type="submit" disabled={pending}>{t.accounts.teamNameSave}</button>
        </span>
      </label>
      {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
    </form>
  );
}

/* Admin (in "Dela"): the open team link (copy, share, QR code), a new link (logs the team
   out) and turning it off (both confirm with a second click). It is opened by "Dela". */
export function TeamLoginForm({ url, qr }: { url: string | null; qr: string | null }) {
  const t = useT();
  const [res, action, pending] = useActionState(teamLogin, null);
  const [armed, setArmed] = useState<"renew" | "close" | null>(null);
  const [copied, setCopied] = useState(false);
  const msg = res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>;
  if (!url) return msg;
  const copy = async () => { try { await navigator.clipboard.writeText(url); setCopied(true); } catch { /* select it by hand */ } };
  // the phone's share sheet where there is one, else copy
  const share = async () => {
    if (!navigator.share) return copy();
    try { await navigator.share({ title: t.app.name, url }); } catch { /* cancelled */ }
  };
  // turning the link off is destructive, so its button is red even before it is armed
  const confirm = (what: "renew" | "close", ask: string, sure: string) => armed === what
    ? <span className="code-row">
        <button className="btn danger" type="submit" name="do" value={what} disabled={pending}>{sure}</button>
        <button className="btn ghost" type="button" onClick={() => setArmed(null)}>{t.common.cancel}</button>
      </span>
    : <button className={"btn ghost" + (what === "close" ? " danger" : "")} type="button" onClick={() => setArmed(what)}>{ask}</button>;
  return (
    <form action={action} className="acc-form" onSubmit={() => { setArmed(null); setCopied(false); }}>
      <label>{t.accounts.teamLink}
        <span className="share-row">
          <input readOnly value={url} onFocus={e => e.currentTarget.select()} />
          <button className="btn" type="button" onClick={copy}>{copied ? t.common.copied : t.common.copy}</button>
        </span>
      </label>
      <button className="btn ghost" type="button" onClick={share}>{t.accounts.teamShare}</button>
      {/* our own SVG, drawn on the server from the link */}
      {qr && <div className="team-qr" role="img" aria-label={t.accounts.teamQrAlt} dangerouslySetInnerHTML={{ __html: qr }} />}
      <p className="acc-note">{t.accounts.teamRenewNote}</p>
      {confirm("renew", t.accounts.teamRenew, t.accounts.teamRenewConfirm)}
      {confirm("close", t.accounts.teamClose, t.accounts.teamCloseConfirm)}
      {msg}
    </form>
  );
}
