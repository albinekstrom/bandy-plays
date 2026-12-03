"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import Icon from "./Icon";

// a 402 from the API: the team has no valid access (access.ts)
const READ_ONLY = "readOnly";

/* The ⋯ menu on a play in the list, its only action button: open it, its tags, duplicate it,
   or delete it (two taps, no confirm() dialog). The open demo passes href and onRemove: its
   plays live in the browser, and it has no tags or duplicate. */
export default function PlayMenu({ id, name, href, onTags, onRemove }: {
  id: string;
  name: string;
  href?: string;
  onTags?: () => void;
  onRemove?: () => void;
}) {
  const router = useRouter();
  const t = useT();
  const [open, setOpen] = useState(false);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const menu = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !toggle.current?.contains(t)) close();
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { close(); toggle.current?.focus(); } };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, [open]);

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);

  function close() { setOpen(false); setArmed(false); setErr(""); }

  async function duplicate() {
    setBusy(true); setErr("");
    try {
      const res = await fetch("/api/plays", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ copyOf: id }) });
      if (!res.ok) throw new Error(res.status === 402 ? READ_ONLY : "");
      router.push(`/spel/${(await res.json()).id}`);
    } catch (e) { setBusy(false); setErr((e as Error).message === READ_ONLY ? t.access.readOnlyAction : t.list.duplicateFailed); }
  }

  async function remove() {
    if (!armed) { setArmed(true); return; }
    if (onRemove) { close(); onRemove(); return; }
    setBusy(true); setErr("");
    try {
      const res = await fetch(`/api/plays/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(res.status === 402 ? READ_ONLY : "");
      close();
      router.refresh();
    } catch (e) { setErr((e as Error).message === READ_ONLY ? t.access.readOnlyAction : t.list.removeFailed); }
    setBusy(false);
  }

  return (
    <>
      <button ref={toggle} className="btn ghost pmenu-btn" type="button" aria-haspopup="menu" aria-expanded={open}
        aria-label={t.list.moreFor(name)} onClick={() => (open ? close() : setOpen(true))}>
        <Icon name="more" />
      </button>
      {open && (
        <div className="pmenu-list" role="menu" ref={menu}>
          <button type="button" role="menuitem" onClick={() => { close(); router.push(href ?? `/spel/${id}`); }}>
            <Icon name="right" /><b>{t.list.open}</b>
          </button>
          {onTags && (
            <button type="button" role="menuitem" onClick={() => { close(); onTags(); }}>
              <Icon name="tag" /><b>{t.list.tags}</b>
            </button>
          )}
          {!onRemove && (
            <button type="button" role="menuitem" disabled={busy} onClick={duplicate}>
              <Icon name="copy" /><b>{t.list.duplicate}</b>
            </button>
          )}
          <button type="button" role="menuitem" disabled={busy} className={"danger" + (armed ? " armed" : "")} onClick={remove}>
            <Icon name="trash" /><b>{armed ? t.list.sure : t.list.remove}</b>
          </button>
          {err && <p className="msg" role="alert">{err}</p>}
        </div>
      )}
    </>
  );
}
