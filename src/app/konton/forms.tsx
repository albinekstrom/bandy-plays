"use client";
import { useActionState, useState } from "react";
import { MIN_PASSWORD } from "@/lib/password";
import { useT } from "@/lib/i18n/client";
import { MAX_DISPLAY } from "@/lib/coachNames";
import OptIn from "@/components/OptIn";
import { changePassword, setEmail, setMarketing, removeAccount, setTeamName, setDisplayName, teamLogin, createInvite, startTwoFactor, enableTwoFactor, disableTwoFactor, type TwoFactorResult } from "./actions";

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

/* My e-mail address (required: it can be changed, not removed). Needs my password. */
export function EmailForm({ email, confirmed, pending: waiting }: { email: string | null; confirmed: boolean; pending: string | null }) {
  const t = useT();
  const [res, action, pending] = useActionState(setEmail, null);
  return (
    <form action={action} className="acc-form" key={res?.ok ? res.msg : "email"}>
      {email && <p className="acc-note">{confirmed ? t.accounts.emailConfirmed(email) : t.accounts.emailUnconfirmed(email)}</p>}
      {waiting && <p className="acc-note">{t.accounts.emailPending(waiting)}</p>}
      <label>{t.accounts.emailLabel}<input name="email" type="email" className="field" defaultValue={waiting ?? email ?? ""} autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254} required /></label>
      <label>{t.twoFactor.password}<input name="pass" type="password" className="field" autoComplete="current-password" required /></label>
      <button className="btn" type="submit" disabled={pending}>{t.accounts.emailSave}</button>
      {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
    </form>
  );
}

/* News mail from Lovtac: tick to say yes, untick to withdraw (no password). */
export function MarketingForm({ on }: { on: boolean }) {
  const t = useT();
  const [res, action, pending] = useActionState(setMarketing, null);
  return (
    <form action={action} className="acc-form" key={res?.ok ? res.msg : "marketing"}>
      <OptIn checked={on} />
      <button className="btn ghost sm" type="submit" disabled={pending}>{t.marketing.save}</button>
      {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
    </form>
  );
}

/* Two-factor for my own account. Off: "Slå på" → QR code and key → code + password → the
   backup codes, shown once. On: code (or backup code) + password turns it off. The codes stay
   here when the page re-renders as "on", until "Jag har sparat dem". */
export function TwoFactorForm({ on, left }: { on: boolean; left: number }) {
  const t = useT();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  if (codes) return (
    <div className="acc-form">
      <p className="msg ok" role="status">{t.twoFactor.enabled}</p>
      <h3 className="acc-h3">{t.twoFactor.codesTitle}</h3>
      <p className="acc-note">{t.twoFactor.codesNote}</p>
      <ul className="backup-codes">{codes.map(c => <li key={c}><code>{c}</code></li>)}</ul>
      <button className="btn" type="button" onClick={() => setCodes(null)}>{t.twoFactor.codesDone}</button>
    </div>
  );
  return on
    ? <TwoFactorOff left={left} onOff={setNote} />
    : <TwoFactorSetup onCodes={setCodes} note={note} />;
}

function TwoFactorSetup({ onCodes, note }: { onCodes: (c: string[]) => void; note: string | null }) {
  const t = useT();
  const [setup, start, starting] = useActionState(startTwoFactor, null);
  const [res, enable, enabling] = useActionState(async (prev: TwoFactorResult, form: FormData) => {
    const r = await enableTwoFactor(prev, form);
    if (r?.codes) onCodes(r.codes);
    return r;
  }, null);
  if (!setup?.key) return (
    <form action={start} className="acc-form">
      <p className="acc-note">{t.twoFactor.offNote}</p>
      <button className="btn" type="submit" disabled={starting}>{t.twoFactor.start}</button>
      {(setup?.msg || note) && <p className={"msg" + (setup ? "" : " ok")} role="status">{setup?.msg || note}</p>}
    </form>
  );
  return (
    <form action={enable} className="acc-form">
      <p className="acc-note">{t.twoFactor.scan}</p>
      {/* our own SVG, drawn on the server from the otpauth link */}
      {setup.qr && <div className="team-qr" role="img" aria-label={t.twoFactor.qrAlt} dangerouslySetInnerHTML={{ __html: setup.qr }} />}
      <label>{t.twoFactor.key}<input readOnly value={setup.key} className="field" onFocus={e => e.currentTarget.select()} /></label>
      <label>{t.twoFactor.code}<input name="code" className="field" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required /></label>
      <label>{t.twoFactor.password}<input name="pass" type="password" className="field" autoComplete="current-password" required /></label>
      <button className="btn" type="submit" disabled={enabling}>{t.twoFactor.enable}</button>
      {res && !res.ok && <p className="msg" role="status">{res.msg}</p>}
    </form>
  );
}

function TwoFactorOff({ left, onOff }: { left: number; onOff: (msg: string) => void }) {
  const t = useT();
  const [res, action, pending] = useActionState(async (prev: TwoFactorResult, form: FormData) => {
    const r = await disableTwoFactor(prev, form);
    if (r?.ok) onOff(r.msg);
    return r;
  }, null);
  return (
    <form action={action} className="acc-form">
      <p className="acc-note">{t.twoFactor.onNote(left)}</p>
      <label>{t.twoFactor.codeOrBackup}<input name="code" className="field" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={20} required /></label>
      <label>{t.twoFactor.password}<input name="pass" type="password" className="field" autoComplete="current-password" required /></label>
      <button className="btn ghost" type="submit" disabled={pending}>{t.twoFactor.disable}</button>
      {res && !res.ok && <p className="msg" role="status">{res.msg}</p>}
    </form>
  );
}

/* Remove an account (second click confirms): another trainer or an old player account
   (admins), or your own (`mine`). The server checks who may, and never removes the last trainer. */
export function RemoveAccount({ name, shown, mine = false }: { name: string; shown: string; mine?: boolean }) {
  const t = useT();
  const [removed, removeAction, removing] = useActionState(removeAccount, null);
  const [armed, setArmed] = useState(false);
  if (removed?.ok) return <p className="msg ok" role="status">{removed.msg}</p>;
  return (
    <form action={removeAction} className="acc-rm">
      <input type="hidden" name="name" value={name} />
      {armed
        ? <span className="code-row">
            <button className="btn danger sm" type="submit" disabled={removing}>{mine ? t.accounts.confirmRemoveMine : t.accounts.confirmRemove(shown)}</button>
            <button className="btn ghost sm" type="button" onClick={() => setArmed(false)}>{t.common.cancel}</button>
          </span>
        : <button className="btn ghost sm danger" type="button" onClick={() => setArmed(true)}
            aria-label={mine ? undefined : `${t.accounts.removeAccount} ${shown}`}>{mine ? t.accounts.removeMine : t.accounts.removeAccount}</button>}
      {removed && <p className="msg" role="status">{removed.msg}</p>}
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
/* My display name (unique in the club): what the team sees and what I sign in with. */
export function DisplayNameForm({ name }: { name: string }) {
  const t = useT();
  const [res, action, pending] = useActionState(setDisplayName, null);
  return (
    <form action={action} className="acc-form">
      <label>{t.accounts.displayLabel}
        <span className="code-row">
          <input name="name" className="field" defaultValue={name} minLength={2} maxLength={MAX_DISPLAY} required autoComplete="name" autoCapitalize="words" spellCheck={false} />
          <button className="btn" type="submit" disabled={pending}>{t.accounts.displaySave}</button>
        </span>
      </label>
      {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
    </form>
  );
}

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
