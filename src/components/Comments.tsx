"use client";
/* A play's comment thread: a button with the count, and a panel at the side (full screen
   on a phone). A comment can be tied to the step being shown; tapping its step chip
   jumps there. On the shared team account the writer types a name, remembered here. */
import { useCallback, useEffect, useRef, useState } from "react";
import { useT, useIntlTag } from "@/lib/i18n/client";
import type { CommentView } from "@/lib/comments";
import type { Line } from "@/lib/lines";
import EmptyState from "./EmptyState";
import Icon from "./Icon";

const MAX_COMMENT = 1000; // as in lib/comments (server-only)
const MAX_AUTHOR = 30;
const NAME_KEY = "bp-comment-name";
const REFRESH = 20_000; // while the panel is open

export default function Comments({ playId, team, at, lineLabel, onJump }: {
  playId: string;
  /** the shared team account: ask for a name */
  team: boolean;
  /** where the board is: step index (0-based), its line, and how many steps there are */
  at: { step: number; line: Line; count: number };
  /** a variant's name, or null when the line is gone (then the chip shows the step only) */
  lineLabel: (line: string) => string | null;
  onJump: (step: number, line: Line) => void;
}) {
  const t = useT();
  const tag = useIntlTag();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<CommentView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [about, setAbout] = useState(true);
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    // read after mount, so the server render and the first client render agree
    const remembered = () => { try { setName(localStorage.getItem(NAME_KEY) ?? ""); } catch { /* storage blocked */ } };
    remembered();
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/plays/${playId}/comments`, { cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      setList(await r.json() as CommentView[]);
      setError(e => e === t.comments.loadFailed ? null : e);
    } catch {
      setError(t.comments.loadFailed);
    }
  }, [playId, t]);

  // the count on the button, then fresh every while the panel is open and the tab is seen
  useEffect(() => {
    const first = () => { void load(); };
    first();
  }, [load]);
  useEffect(() => {
    if (!open) return;
    const fresh = () => { void load(); };
    fresh();
    const id = setInterval(() => { if (document.visibilityState === "visible") void load(); }, REFRESH);
    return () => clearInterval(id);
  }, [open, load]);
  useEffect(() => { if (open) endRef.current?.scrollIntoView({ block: "end" }); }, [open, list?.length]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    const author = name.trim();
    if (team && !author) { setError(t.comments.nameNeeded); return; }
    setBusy(true);
    setError(null);
    try {
      const tied = about && at.count > 1;
      const r = await fetch(`/api/plays/${playId}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body, author, step: tied ? at.step : null, line: tied ? at.line : null }),
      });
      if (r.status === 429) { setError(t.comments.tooMany); return; }
      if (!r.ok) {
        const why = (await r.json().catch(() => null) as { error?: string } | null)?.error;
        setError(why === "name" ? t.comments.nameNeeded : t.comments.sendFailed);
        return;
      }
      const made = await r.json() as CommentView;
      setList(l => [...(l ?? []).filter(c => c.id !== made.id), made]);
      setText("");
      if (team) try { localStorage.setItem(NAME_KEY, author); } catch { /* storage blocked */ }
    } catch {
      setError(t.comments.sendFailed);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      const r = await fetch(`/api/plays/${playId}/comments/${id}`, { method: "DELETE" });
      if (!r.ok) throw new Error(String(r.status));
      setList(l => (l ?? []).filter(c => c.id !== id));
    } catch {
      setError(t.comments.removeFailed);
    }
  };

  const when = new Intl.DateTimeFormat(tag, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const n = list?.length ?? 0;

  return <>
    {/* the count as a badge; on a phone only the icon and the badge show (the label stays for screen readers) */}
    <button className="btn ghost comments-btn" type="button" aria-expanded={open} aria-label={t.comments.button(n)} onClick={() => setOpen(o => !o)}>
      <Icon name="comment" /><span className="btn-text">{t.comments.title}</span>{n > 0 && <span className="count-badge" aria-hidden="true">{n}</span>}
    </button>
    {open && (
      <aside className="comments" role="dialog" aria-label={t.comments.title}>
        <header className="comments-head">
          <h2>{t.comments.title}</h2>
          <button className="btn ghost sm" type="button" onClick={() => setOpen(false)}>{t.common.close}</button>
        </header>
        <ol className="comments-list">
          {list && !list.length && <li className="empty-state-wrap"><EmptyState small title={t.comments.empty} /></li>}
          {list?.map(c => {
            const variant = c.line ? lineLabel(c.line) : null;
            return (
              <li key={c.id} className="comment">
                <p className="comment-meta">
                  <b>{c.author}</b>
                  {c.coach && <span className="role-tag coach-tag">{t.board.coach}</span>}
                  <time dateTime={c.createdAt}>{when.format(new Date(c.createdAt))}</time>
                  {c.step !== null && (
                    <button type="button" className="comment-step" aria-label={t.comments.goToStep(c.step + 1)}
                      onClick={() => { onJump(c.step!, variant ? c.line : null); if (matchMedia("(max-width: 700px)").matches) setOpen(false); }}>
                      {t.comments.step(c.step + 1)}{variant ? ` · ${variant}` : ""}
                    </button>
                  )}
                  {c.canRemove && (
                    <button type="button" className="comment-rm" aria-label={t.comments.removeAria(c.author)} onClick={() => remove(c.id)}>{t.comments.remove}</button>
                  )}
                </p>
                <p className="comment-body">{c.body}</p>
              </li>
            );
          })}
          <li ref={endRef} aria-hidden="true" />
        </ol>
        <form className="comments-form" onSubmit={send}>
          {team && (
            <label>{t.comments.yourName}
              <input className="field" value={name} onChange={e => setName(e.target.value)} maxLength={MAX_AUTHOR} autoComplete="given-name" />
            </label>
          )}
          <label>{t.comments.commentAria}
            <textarea className="field" value={text} onChange={e => setText(e.target.value)} rows={3} maxLength={MAX_COMMENT}
              onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit(); }} />
          </label>
          <div className="comments-row">
            {at.count > 1 && (
              <label className="comments-about">
                <input type="checkbox" checked={about} onChange={e => setAbout(e.target.checked)} />
                {t.comments.aboutStep(at.step + 1)}
              </label>
            )}
            <button className="btn" type="submit" disabled={busy || !text.trim()}>{t.comments.send}</button>
          </div>
          {error && <p className="msg" role="status">{error}</p>}
        </form>
      </aside>
    )}
  </>;
}
