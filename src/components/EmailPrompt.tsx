"use client";
/* The home page asks a trainer without an address for one (needsEmail in lib/emails.ts). It
   can't be closed or put off: no close button, Escape does nothing, a click outside does
   nothing, the page behind is inert. Signing out is always there. It saves the way
   Inställningar does (addEmail: the address with his password, pending until its link is
   used) and closes as soon as the address is pending; then the confirmation notice shows. */
import { startTransition, useActionState, useEffect, useRef } from "react";
import { useT } from "@/lib/i18n/client";
import { addEmail } from "@/app/konton/actions";
import { logout } from "@/app/login/actions";
import { inertOutside, requiredDialogKey } from "@/lib/modal";
import OptIn from "./OptIn";

const CONTROLS = "input:not([disabled]),button:not([disabled]),a[href]";

export default function EmailPrompt({ open, email }: { open: boolean; email: string | null }) {
  const t = useT();
  const [res, action, pending] = useActionState(addEmail, null);
  const pop = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const show = open && !res?.ok;

  useEffect(() => {
    if (!show || !pop.current) return;
    const undo = inertOutside(pop.current);
    first.current?.focus();
    return undo;
  }, [show]);

  if (!show) return res?.ok ? <p className="notice" role="status">{res.msg}</p> : null;

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(CONTROLS));
    const r = requiredDialogKey(e.key, e.shiftKey, items.length, items.indexOf(document.activeElement as HTMLElement));
    if (r.prevent) { e.preventDefault(); e.stopPropagation(); }
    if (r.focus !== undefined) items[r.focus]?.focus();
  };

  return (
    <div className="pop" ref={pop}>
      <div className="pop-card email-card" role="dialog" aria-modal="true" aria-labelledby="email-h" aria-describedby="email-k" onKeyDown={onKeyDown}>
        <h2 id="email-h">{t.emailPrompt.title}</h2>
        <p className="email-lead" id="email-k">{t.emailPrompt.lead}</p>
        {/* submitted by hand: a form action would empty the fields when the answer is an error */}
        <form className="acc-form email-form" onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); startTransition(() => action(f)); }}>
          <label>{t.accounts.emailLabel}
            <input ref={first} name="email" type="email" className="field" defaultValue={email ?? ""} autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254} required />
          </label>
          <label>{t.twoFactor.password}
            <input name="pass" type="password" className="field" autoComplete="current-password" required aria-describedby="email-pw" />
            <span className="email-hint" id="email-pw">{t.emailPrompt.passwordHint}</span>
          </label>
          <OptIn />
          <button className="btn" type="submit" disabled={pending}>{t.emailPrompt.save}</button>
          {res && !res.ok && <p className="msg" role="alert">{res.msg}</p>}
        </form>
        <form action={logout} className="email-out">
          <button className="text-btn" type="submit">{t.home.logout}</button>
        </form>
      </div>
    </div>
  );
}
