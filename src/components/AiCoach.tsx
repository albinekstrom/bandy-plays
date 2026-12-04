"use client";
/* "AI-förslag": the coach describes a play (or what happens next in the open one), the
   server asks Claude (src/lib/aiCoach) and the proposal plays on a preview rink. Nothing is
   saved before "Använd förslaget": a new play then goes through POST /api/plays, next steps
   through the editor's own commit and autosave (onAccept). */
import { useEffect, useState, type MouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Piece, PlayData, Step } from "@/lib/types";
import { useT } from "@/lib/i18n/client";
import PlayPreview from "./PlayPreview";
import Rich from "./Rich";

/* month, used, included and billed with a monthly quota (Premium, a trial); priceSek when proposals beyond it are billed */
type Status = { tier: "premium" | "unlimited"; configured: boolean; month?: string; used?: number; included?: number; billed?: boolean; priceSek?: number };
type Proposal =
  | { id: string; mode: "new"; name: string; data: PlayData }
  | { id: string; mode: "next"; base: number; steps: Step[] };

export type NextProps = { playId: string; name: string; pieces: Piece[]; steps: Step[]; sport?: string };

export default function AiCoach({ open, onClose, onAccept, onLeave }: {
  /** The open play's line being edited ("next steps"), or nothing for a new play. */
  open?: NextProps;
  onClose: () => void;
  /** The editor's way out through a link (saves first). */
  onLeave?: (e: MouseEvent<HTMLAnchorElement>) => void;
  /** Next steps: put them in the play; false when the play changed meanwhile. */
  onAccept?: (base: number, steps: Step[]) => boolean;
}) {
  const t = useT();
  const router = useRouter();
  const mode = open ? "next" : "new";
  const [status, setStatus] = useState<Status | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // no proposal without (more) Premium: "notAllowed" (Gratis) or "quotaUsed" (a trial's month used up)
  const [locked, setLocked] = useState<"notAllowed" | "quotaUsed" | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/ai/suggest").then(async res => {
      const body = await res.json().catch(() => ({}));
      if (!live) return;
      if (res.ok) {
        const st = body as Status;
        setStatus(st);
        if (st.billed === false && st.included !== undefined && (st.used ?? 0) >= st.included) setLocked("quotaUsed");
      }
      else if (body.error === "notAllowed") setLocked("notAllowed");
      else setError(t.ai.errors[body.error] ?? t.ai.errors.other);
    }).catch(() => { if (live) setError(t.ai.errors.other); });
    return () => { live = false; };
  }, [t]);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [busy, onClose]);

  // one yes a month for proposals beyond the included ones, remembered in this browser
  const extraKey = status?.month ? `lovtac-ai-extra:${status.month}` : null;
  const saidYes = () => !!extraKey && localStorage.getItem(extraKey) === "1";
  const willCost = !!status?.billed && status.included !== undefined && (status.used ?? 0) >= status.included;

  async function ask(yes = false) {
    if (yes && extraKey) localStorage.setItem(extraKey, "1");
    if (willCost && !yes && !saidYes()) { setConfirm(true); return; }
    setConfirm(false);
    setBusy(true);
    setError(null);
    setProposal(null);
    try {
      const res = await fetch("/api/ai/suggest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode, text, confirmExtra: yes || saidYes(), ...(open ?? {}) }),
      });
      const body = await res.json().catch(() => ({}));
      if (body.tier) setStatus(s => (s ? { ...s, ...body } : s));
      if (res.status === 402) {
        if (extraKey) localStorage.removeItem(extraKey);
        setStatus(s => (s ? { ...s, priceSek: body.priceSek ?? s.priceSek } : s));
        setConfirm(true);
      }
      else if (body.error === "notAllowed" || body.error === "quotaUsed") setLocked(body.error);
      else if (!res.ok) setError(t.ai.errors[body.error] ?? t.ai.errors.other);
      else setProposal(body as Proposal);
    } catch {
      setError(t.ai.errors.failed);
    }
    setBusy(false);
  }

  const markUsed = (id: string) => fetch("/api/ai/accept", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => {});

  async function use() {
    if (!proposal) return;
    if (proposal.mode === "next") {
      if (!onAccept?.(proposal.base, proposal.steps)) { setError(t.ai.errors.changed); return; }
      void markUsed(proposal.id);
      onClose();
      return;
    }
    setBusy(true);
    const res = await fetch("/api/plays", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: proposal.name, data: proposal.data }),
    }).catch(() => null);
    if (!res?.ok) { setBusy(false); setError(t.ai.errors.saveFailed); return; }
    const { id } = await res.json();
    await markUsed(proposal.id);
    router.push(`/spel/${id}`);
  }

  const preview: { data: PlayData; name: string } | null = !proposal ? null
    : proposal.mode === "new" ? { data: proposal.data, name: proposal.name }
    : { data: { pieces: open!.pieces, steps: proposal.steps, sport: open!.sport }, name: open!.name };
  const left = status?.included !== undefined ? Math.max(0, status.included - (status.used ?? 0)) : null;
  const usable = !!status?.configured && !locked;

  return (
    <div className="pop ai-pop" role="dialog" aria-modal="true" aria-labelledby="ai-h"
      onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="pop-card ai-card">
        <h2 id="ai-h">{t.ai.title}</h2>
        {!proposal && <p className="ai-intro">{mode === "next" ? t.ai.introNext : t.ai.introNew}</p>}
        {status && !status.configured && <p className="ai-note" role="status">{t.ai.errors.notSetUp}</p>}
        <label className="ai-field">
          <span className="cap-lbl">{t.ai.label}</span>
          <textarea className="field" rows={proposal ? 2 : 4} maxLength={600} value={text} placeholder={t.ai.placeholder}
            onChange={e => setText(e.target.value)} disabled={busy || !usable} autoFocus />
        </label>
        {preview && (
          <div className="ai-preview">
            <p className="pop-k">{proposal!.mode === "new" ? t.ai.preview(preview.name) : t.ai.previewNext(Math.max(1, proposal!.steps.length - 1))}</p>
            <PlayPreview key={proposal!.id} data={preview.data} name={preview.name} />
          </div>
        )}
        {left !== null && status && <p className="ai-count">{status.billed ? t.ai.included(left, status.included ?? 0, status.priceSek ?? 0) : t.ai.includedOnly(left, status.included ?? 0)}</p>}
        {busy && <p className="ai-busy" role="status">{t.ai.busy}</p>}
        {locked && <p className="msg" role="alert">{t.ai.errors[locked]} <Link href="/premium" onClick={onLeave}>{t.ai.toPremium}</Link></p>}
        {error && <p className="msg" role="alert">{error}</p>}
        {confirm && !busy ? (
          <div className="ai-confirm" role="alert">
            <p>{t.ai.confirmExtra(status?.priceSek ?? 0)}</p>
            <div className="ai-actions">
              <button className="btn" type="button" onClick={() => ask(true)}>{t.ai.confirmYes(status?.priceSek ?? 0)}</button>
              <button className="btn ghost" type="button" onClick={() => setConfirm(false)}>{t.ai.cancel}</button>
            </div>
          </div>
        ) : (
          <div className="ai-actions">
            {proposal ? <>
              <button className="btn" type="button" onClick={use} disabled={busy}>{t.ai.use}</button>
              <button className="btn ghost" type="button" onClick={() => ask()} disabled={busy || text.trim().length < 3}>{t.ai.retry}</button>
            </> : (
              <button className="btn" type="button" onClick={() => ask()} disabled={busy || !usable || text.trim().length < 3}>
                {mode === "next" ? t.ai.createNext : t.ai.createNew}
              </button>
            )}
            <button className="btn ghost" type="button" onClick={onClose} disabled={busy}>{t.ai.cancel}</button>
          </div>
        )}
        <p className="ai-privacy"><Rich text={t.ai.privacy} /></p>
      </div>
    </div>
  );
}

/** The "AI-förslag" button next to "Nytt spel" on the home page. */
export function AiNewPlayButton() {
  const t = useT();
  const [openPanel, setOpenPanel] = useState(false);
  return <>
    <button className="btn ghost" type="button" onClick={() => setOpenPanel(true)}>{t.ai.button}</button>
    {openPanel && <AiCoach onClose={() => setOpenPanel(false)} />}
  </>;
}
