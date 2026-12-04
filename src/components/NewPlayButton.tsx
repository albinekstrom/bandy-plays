"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import AiCoach from "./AiCoach";
import Icon from "./Icon";

/* "Nytt spel": a small menu with a blank rink or an AI suggestion (the AI coach's panel, which
   itself tells a team without Premium where to get it). */
export default function NewPlayButton({ big = false }: { big?: boolean }) {
  const router = useRouter();
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [ai, setAi] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const n = e.target as Node;
      if (!menu.current?.contains(n) && !toggle.current?.contains(n)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); toggle.current?.focus(); } };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, [open]);

  async function blank() {
    setOpen(false);
    setBusy(true);
    const res = await fetch("/api/plays", { method: "POST" });
    if (res.ok) router.push(`/spel/${(await res.json()).id}`);
    else setBusy(false);
  }

  return (
    <span className="newplay">
      <button ref={toggle} className={"btn" + (big ? " big" : "")} type="button" disabled={busy}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon name="plus" />{t.home.newPlay}
      </button>
      {open && (
        <div className="pmenu-list" role="menu" ref={menu}>
          <button type="button" role="menuitem" onClick={blank}><Icon name="pencil" /><b>{t.home.newBlank}</b></button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); setAi(true); }}><Icon name="run" /><b>{t.home.newWithAi}</b></button>
        </div>
      )}
      {ai && <AiCoach onClose={() => setAi(false)} />}
    </span>
  );
}
