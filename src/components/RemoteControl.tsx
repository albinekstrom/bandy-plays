"use client";
/* The coach's phone as a remote for a presentation screen. */
import Link from "next/link";
import { pollWhileVisible } from "@/lib/poll";
import { useT } from "@/lib/i18n/client";
import Icon from "./Icon";
import { useEffect, useState } from "react";

export interface ScreenState {
  name: string;
  k: number;
  n: number;
  text: string;
  playing: boolean;
  line: string;
  choice: { id: string; label: string; badge: string | null }[] | null;
}

export default function RemoteControl({ code }: { code: string }) {
  const t = useT();
  const [state, setState] = useState<ScreenState | null>(null);
  const [lost, setLost] = useState(false);
  const [busy, setBusy] = useState(false);

  const [error, setError] = useState(false);
  const [tooMany, setTooMany] = useState(false);

  useEffect(() => {
    // a wrong code counts as a guess on the server: once it is gone, stop asking
    let gone = false;
    return pollWhileVisible(async signal => {
      if (gone) return;
      const res = await fetch(`/api/fjarr/${code}`, { cache: "no-store", signal });
      if (res.status === 429) { gone = true; setTooMany(true); return; }
      if (res.status === 404 || res.status === 401 || res.status === 403) { gone = true; setLost(true); return; }
      if (!res.ok) return;
      const r = await res.json();
      if (signal.aborted) return;
      setLost(false);
      if (r.state) setState(r.state as ScreenState);
    }, 800);
  }, [code]);

  async function send(cmd: string) {
    setBusy(true);
    setError(false);
    try {
      const res = await fetch(`/api/fjarr/${code}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cmd }),
      });
      if (!res.ok) throw new Error();
      navigator.vibrate?.(15);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  if (lost || tooMany) return (
    <main className="gate">
      <div className="title"><h1>{t.remote.lostTitle}</h1></div>
      <p>{tooMany ? t.remote.tooMany : t.remote.lostText(code)}</p>
      <Link className="btn" href="/fjarr">{t.remote.enterNew}</Link>
    </main>
  );

  return (
    <main className="remote">
      <header className="title">
        <span className="kicker">{t.remote.kicker(code)}</span>
        <h1>{state?.name ?? t.remote.connecting}</h1>
      </header>
      {error && <p className="msg" role="alert">{t.remote.sendFailed}</p>}
      {state && <>
        <p className="remote-step"><b>{t.remote.stepOf(state.k + 1, state.n)}</b>{state.line ? ` · ${state.line}` : ""}<br />{state.text}</p>
        {state.choice ? (
          <div className="remote-choice">
            <p>{t.remote.whoGets}</p>
            {state.choice.map(o => (
              <button key={o.id} type="button" className="btn" disabled={busy} onClick={() => send("pick:" + o.id)}>
                {o.badge ? `${o.badge} · ` : ""}{o.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="remote-pad">
            <button type="button" className="btn ghost" disabled={busy} onClick={() => send("prev")} aria-label={t.common.prevStep}><Icon name="left" size={24} />{t.remote.prev}</button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => send("first")}>{t.remote.toStart}</button>
            <button type="button" className="btn ghost wide" disabled={busy} onClick={() => send("all")}>{t.common.playAll}</button>
            {/* the big one last: nearest the thumb */}
            <button type="button" className="btn big" disabled={busy} onClick={() => send(state.playing ? "stop" : "next")}>{state.playing ? t.common.pause : t.common.playStep}</button>
          </div>
        )}
      </>}
    </main>
  );
}
