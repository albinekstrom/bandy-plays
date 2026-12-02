"use client";
/* Shows a small notice when a newer version of the site has been deployed. */
import { useEffect, useState } from "react";
import { flushAll } from "@/lib/unsaved";
import { useT } from "@/lib/i18n/client";
import Icon from "./Icon";

const MINE = process.env.BUILD_ID;
const EVERY = 5 * 60 * 1000;

export default function UpdateNotice() {
  const t = useT();
  const [stale, setStale] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // save any unsaved work before reloading; never reload over something unsaved
  const reload = async () => {
    setBusy(true);
    setFailed(false);
    if (await flushAll()) location.reload();
    else { setBusy(false); setFailed(true); }
  };

  useEffect(() => {
    let alive = true;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/version", { cache: "no-store" });
        if (!res.ok) return;
        const { id } = (await res.json()) as { id?: string };
        if (alive && id && MINE && id !== MINE) setStale(true);
      } catch { /* offline: try again later */ }
    };
    const timer = setInterval(check, EVERY);
    document.addEventListener("visibilitychange", check);
    check();
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", check); };
  }, []);

  if (!stale || hidden) return null;
  return (
    <div className="update" role="status">
      <span>{failed ? t.update.saveFailed : t.update.newVersion}</span>
      <button type="button" className="update-go" onClick={reload} disabled={busy}>{busy ? t.update.saving : t.update.reload}</button>
      <button type="button" className="icon-btn" aria-label={t.common.close} onClick={() => setHidden(true)}><Icon name="close" /></button>
    </div>
  );
}
