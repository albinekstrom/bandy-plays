"use client";
/* The coach's phone as a remote for a presentation screen. */
import Link from "next/link";
import { pollWhileVisible } from "@/lib/poll";
import { useT } from "@/lib/i18n/client";
import Icon from "./Icon";
import Rink from "./Rink";
import { sportById } from "@/lib/sports";
import { useEffect, useState } from "react";

export interface ScreenState {
  name: string;
  k: number;
  n: number;
  text: string;
  playing: boolean;
  line: string;
  choice: { id: string; label: string; badge: string | null }[] | null;
  /** the step as a small rink: sport id, pieces [x, y, ours (1) or theirs (0), shown code], ball.
      Missing from screens opened before it existed. */
  mini?: { sport: string | null; p: [number, number, 0 | 1, string][]; b: [number, number] };
}

/** The screen's current step, read-only: where everyone stands and the ball. */
function MiniRink({ mini, label }: { mini: NonNullable<ScreenState["mini"]>; label: string }) {
  const sport = sportById(mini.sport);
  return (
    <figure className="remote-rink">
      <svg viewBox={`-4 -3 ${sport.length + 8} ${sport.width + 6}`} role="img" aria-label={label}>
        <Rink portrait={false} sport={sport} zone={null} />
        {mini.p.map(([x, y, us, code], i) => (
          <g key={i} transform={`translate(${x} ${y}) scale(1.6)`}>
            <circle className={us ? "p-us" : "p-them"} r={us ? 1.4 : 1.2} />
            {code && <text className="p-lbl" dy="0.345em" style={code.length > 1 ? { fontSize: "1px" } : undefined}>{code}</text>}
          </g>
        ))}
        <circle className="ball" cx={mini.b[0]} cy={mini.b[1]} r={1} />
      </svg>
    </figure>
  );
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
        {state.mini && Array.isArray(state.mini.p) &&<MiniRink mini={state.mini} label={t.board.remoteMiniAria(state.k + 1)} />}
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
