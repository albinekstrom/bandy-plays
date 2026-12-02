"use client";
/* "Dela": a dialog in the middle of the screen where the admin ticks the plays the team
   login sees (or all), and gets the team link + QR code. The link stays the same when the
   choice changes; "Ny länk" replaces it and "Stäng av" turns it off (in TeamLoginForm). */
import { startTransition, useActionState, useEffect, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { shareWithTeam } from "@/app/konton/actions";
import { TeamLoginForm } from "@/app/konton/forms";
import Icon from "./Icon";

export default function ShareTeam({ plays, shared, url, qr }: {
  plays: { id: string; name: string }[];
  shared: string[];
  url: string | null;
  qr: string | null;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(shared));
  const [res, action, pending] = useActionState(shareWithTeam, null);

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open]);

  const show = () => { setPicked(new Set(shared.filter(id => plays.some(p => p.id === id)))); setOpen(true); };
  const all = plays.length > 0 && plays.every(p => picked.has(p.id));
  const toggle = (id: string) => setPicked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return <>
    <button className="btn ghost" type="button" onClick={show}><Icon name="team" />{t.share.button}</button>
    {open && (
      <div className="pop" onClick={e => { if (e.target === e.currentTarget) setOpen(false); }}>
        <div className="pop-card share-card" role="dialog" aria-modal="true" aria-labelledby="share-title">
          <header className="share-head">
            <h2 id="share-title">{t.share.title}</h2>
            <button className="icon-btn" type="button" aria-label={t.common.close} onClick={() => setOpen(false)}><Icon name="close" /></button>
          </header>
          <p className="pop-k">{t.share.note}</p>
          {/* submitted by hand: a form action would reset the ticked boxes to unticked */}
          <form className="share-form" onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); startTransition(() => action(f)); }}>
            {plays.length ? <>
              <label className="share-all">
                <input type="checkbox" checked={all} onChange={() => setPicked(all ? new Set() : new Set(plays.map(p => p.id)))} />
                {t.share.all} <span className="share-count">{t.share.count(picked.size, plays.length)}</span>
              </label>
              <ul className="share-list">
                {plays.map(p => (
                  <li key={p.id}>
                    <label>
                      <input type="checkbox" name="play" value={p.id} checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
                      <span>{p.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </> : <p className="pop-k">{t.share.none}</p>}
            <button className="btn" type="submit" disabled={pending}>{t.share.submit}</button>
            {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
          </form>
          {/* once the link exists it folds away: choosing plays is what the dialog is mostly for */}
          {url ? (
            <details className="share-link">
              <summary><h3>{t.accounts.teamTitle}</h3><span className="share-count">{t.share.linkToggle}</span><Icon name="down" /></summary>
              <p className="pop-k">{t.share.linkNote}</p>
              <TeamLoginForm url={url} qr={qr} />
            </details>
          ) : (
            <section className="share-link">
              <h3>{t.accounts.teamTitle}</h3>
              <p className="pop-k">{t.share.noLink}</p>
            </section>
          )}
        </div>
      </div>
    )}
  </>;
}
