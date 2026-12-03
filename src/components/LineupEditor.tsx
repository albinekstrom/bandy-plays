"use client";
/* The team's lineup: drag the players on the ice into place. Substitutes (avbytare) sit on the
   bench by the middle line (under the rink; on a standing phone rink, beside it). The player
   lists sit in a panel beside the rink (under it on a phone) with two tabs, "Start 11" and
   "Avbytare"; the panel can be hidden so the rink fills the screen, e.g. on a TV, and this
   device remembers it. Drag a substitute onto a player on the ice, or pick him in "Byter mot",
   to draw who he replaces; drag him to an empty spot to put him on. Saves by itself. */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Rink from "./Rink";
import { DEFAULT_SPORT } from "@/lib/sports";
import { useT } from "@/lib/i18n/client";
import { ON_ICE, MAX_PLAYERS, POS_RE, onIce, tidySubs, type Lineup, type LineupPlayer } from "@/lib/lineup";
import { saveLineup } from "@/app/uppstallning/actions";
import Icon from "./Icon";
import EmptyState from "./EmptyState";

// the lineup is for the team's one sport; per-team sports come with multiple teams (#11)
const SPORT = DEFAULT_SPORT;
const { length: L, width: W, start: { us: US_START } } = SPORT;
const MIDY = W / 2;

const newId = () => globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const R = 3.2;              // player circle radius on this page (bigger than in plays)
const HIT = R * 1.6;        // how near a substitute must be dropped to a player to replace him
const BENCH_Y = W + 7;      // first bench row, under the rink
const BENCH_ROW = 10;       // metres between bench rows
const BENCH_GAP = 9;        // metres between substitutes
const PER_ROW = 9;
const PANEL_KEY = "bp-lineup-panel"; // "0": the list is hidden on this device
const round = (v: number) => Math.round(v * 10) / 10;

/** Where substitute i sits: rows centred on the middle line. */
function benchSpot(i: number, n: number): [number, number] {
  const row = Math.floor(i / PER_ROW), inRow = Math.min(PER_ROW, n - row * PER_ROW);
  return [L / 2 + (i % PER_ROW - (inRow - 1) / 2) * BENCH_GAP, BENCH_Y + row * BENCH_ROW];
}

type Tab = "ice" | "bench";

// teamReadOnly: a trainer whose team has no valid access (access.ts): told why editing is off
export default function LineupEditor({ initial, canEdit, team = false, teamReadOnly = false, teamName }: { initial: Lineup; canEdit: boolean; team?: boolean; teamReadOnly?: boolean; teamName: string }) {
  const t = useT();
  const [players, setRaw] = useState<LineupPlayer[]>(initial.players);
  const [saved, setSaved] = useState(JSON.stringify(initial.players));
  const [status, setStatus] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [sel, setSel] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  const [tab, setTab] = useState<Tab>("ice");
  const [panel, setPanel] = useState(true);
  const [portrait, setPortrait] = useState(false);
  const worldRef = useRef<SVGGElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const busy = useRef(false);

  // read after mount, so the server render and the first client render agree
  useEffect(() => {
    const load = () => { try { setPanel(localStorage.getItem(PANEL_KEY) !== "0"); } catch { /* storage blocked */ } };
    load();
  }, []);
  const togglePanel = () => setPanel(v => {
    try { localStorage.setItem(PANEL_KEY, v ? "0" : "1"); } catch { /* storage blocked */ }
    return !v;
  });

  // a standing rink on narrow portrait screens (we attack upwards, the bench at the side)
  useEffect(() => {
    const mq = matchMedia("(max-width: 700px) and (orientation: portrait)");
    const on = () => setPortrait(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  // every change keeps the substitutions sound (a line only to someone on the ice)
  const setPlayers = (f: (ps: LineupPlayer[]) => LineupPlayer[]) => setRaw(ps => tidySubs(f(ps)));

  const ice = players.filter(onIce);
  const bench = players.filter(p => !onIce(p));
  const byId = new Map(players.map(p => [p.id, p]));
  const json = JSON.stringify(players);
  const dirty = json !== saved;
  const bad = players.some(p => !POS_RE.test(p.pos));
  const rows = Math.max(1, Math.ceil(bench.length / PER_ROW));
  const viewH = W + 3 + 4 + rows * BENCH_ROW;
  /** A point on the rink (metres) where it is drawn: the same, or turned a quarter for the standing rink. */
  const onScreen = (x: number, y: number): [number, number] => (portrait ? [y, L - x] : [x, y]);

  // the newest edit, for a save started from a timer or from a link
  const latest = useRef({ json, saved, bad });
  useEffect(() => { latest.current = { json, saved, bad }; });

  /** Save what is shown now (after a save already on its way); true when it is all saved. */
  const flush = async (): Promise<boolean> => {
    while (busy.current) await new Promise(r => setTimeout(r, 50));
    const { json: now, saved: done, bad: invalid } = latest.current;
    if (now === done) return true;
    if (invalid) return false;
    busy.current = true;
    setStatus({ busy: true, error: null });
    const r = await saveLineup({ players: JSON.parse(now) }).catch(() => ({ ok: false, msg: t.lineup.saveFailed }));
    busy.current = false;
    if (r.ok) { setSaved(now); latest.current = { ...latest.current, saved: now }; }
    setStatus({ busy: false, error: r.ok ? null : r.msg ?? t.lineup.saveFailed });
    return r.ok && latest.current.json === now;
  };

  // save by itself a moment after the last change (one request at a time; a change made
  // while one is out is saved when it returns)
  useEffect(() => {
    if (!canEdit || !dirty || bad || drag) return;
    const timer = setTimeout(() => { if (!busy.current) void flush(); }, 700);
    return () => clearTimeout(timer);
  }, [canEdit, dirty, bad, drag, json, status.busy]); // eslint-disable-line react-hooks/exhaustive-deps

  // leaving through an app link saves first (beforeunload doesn't run for those), and stays
  // here if the save fails
  const router = useRouter();
  const leave = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!canEdit || (!dirty && !status.busy)) return;
    e.preventDefault();
    const href = e.currentTarget.getAttribute("href")!;
    void flush().then(ok => { if (ok) router.push(href); });
  };

  // warn before leaving with changes not yet saved
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [dirty]);

  const update = (id: string, patch: Partial<LineupPlayer>) => setPlayers(ps => ps.map(p => (p.id === id ? { ...p, ...patch } : p)));

  /** The pointer in rink metres (through the rink's own turn on a standing rink). */
  const toWorld = (e: React.PointerEvent): [number, number] => {
    const w = new DOMPoint(e.clientX, e.clientY).matrixTransform(worldRef.current!.getScreenCTM()!.inverse());
    return [clamp(w.x, 0, L), clamp(w.y, 0, viewH - 3)];
  };

  /** A substitute goes on at his position's usual spot if it is free, else in front of our goal. */
  const spotFor = (pos: string): [number, number] => {
    const std = US_START.find(([lbl]) => lbl === pos);
    const taken = (x: number, y: number) => ice.some(p => Math.hypot(p.x! - x, p.y! - y) < 4);
    if (std && !taken(std[1], std[2])) return [std[1], std[2]];
    for (let i = 0; i < 20; i++) { const x = 20 + (i % 5) * 6, y = MIDY + (Math.floor(i / 5) - 1.5) * 8; if (!taken(x, y)) return [x, y]; }
    return [30, MIDY];
  };

  const toBench = (id: string) => setPlayers(ps => ps.map(p => (p.id === id ? { id: p.id, name: p.name, pos: p.pos } : p)));
  const toIce = (id: string, at?: [number, number]) => {
    if (ice.length >= ON_ICE) return;
    const p = players.find(x => x.id === id)!;
    const [x, y] = at ?? spotFor(p.pos);
    setPlayers(ps => ps.map(q => (q.id === id ? { id: q.id, name: q.name, pos: q.pos, x: round(x), y: round(y) } : q)));
  };
  const setReplaces = (id: string, target: string | null) =>
    setPlayers(ps => ps.map(p => {
      if (p.id !== id) return p;
      const { replaces: _r, ...rest } = p;
      void _r;
      return target ? { ...rest, replaces: target } : rest;
    }));
  const addSub = () => {
    if (players.length >= MAX_PLAYERS) return;
    const id = newId();
    setPlayers(ps => [...ps, { id, name: "", pos: "A" }]);
    setSel(id);
  };
  const remove = (id: string) => { setPlayers(ps => ps.filter(p => p.id !== id)); if (sel === id) setSel(null); };

  /** The player on the ice under a dragged substitute, if any. */
  const dragged = drag ? byId.get(drag.id) : undefined;
  const target = drag && dragged && !onIce(dragged)
    ? ice.reduce<{ p: LineupPlayer; d: number } | null>((best, p) => {
        const d = Math.hypot(p.x! - drag.x, p.y! - drag.y);
        return d < HIT && (!best || d < best.d) ? { p, d } : best;
      }, null)?.p ?? null
    : null;

  const drop = () => {
    if (!drag) return;
    const p = byId.get(drag.id);
    setDrag(null);
    if (!p) return;
    const onRink = drag.y <= W;
    if (onIce(p)) {
      if (onRink) update(p.id, { x: round(drag.x), y: round(drag.y) });
      else toBench(p.id); // dragged off the ice onto the bench
    } else if (target) {
      setReplaces(p.id, p.replaces === target.id ? null : target.id); // the same player again takes it back
    } else if (onRink) toIce(p.id, [drag.x, drag.y]); // in from the bench (not if 11 are on)
  };

  const label = (p: LineupPlayer) => (p.name ? `${p.pos} ${p.name}` : p.pos);
  // on the rink: first names only, and the name above the piece when another piece sits just under it on screen
  const firstName = (p: LineupPlayer) => p.name.trim().split(/\s+/)[0] ?? "";
  const crowdedBelow = (p: LineupPlayer, x: number, y: number) => {
    const [sx, sy] = onScreen(x, y);
    return ice.some(q => {
      if (q.id === p.id) return false;
      const [qx, qy] = onScreen(q.x!, q.y!);
      return qy > sy && qy - sy < 10 && Math.abs(qx - sx) < 7;
    });
  };
  // a substitute without a position of his own ("A") shows his initials
  const shown = (p: LineupPlayer) => {
    if (onIce(p) || p.pos !== "A" || !p.name.trim()) return p.pos;
    return p.name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join("").toUpperCase();
  };

  const piece = (p: LineupPlayer, x: number, y: number) => (
    <g key={p.id} transform={`translate(${x} ${y})`} className={"lu-p" + (canEdit ? " drag" : "") + (drag?.id === p.id ? " dragging" : "") + (target?.id === p.id ? " target" : "")}
      onPointerDown={e => {
        setSel(p.id);
        if (!canEdit) return;
        const [wx, wy] = toWorld(e);
        setDrag({ id: p.id, x: wx, y: wy });
        try { svgRef.current?.setPointerCapture(e.pointerId); } catch { /* stale pointer */ }
      }}>
      {/* upright on the standing rink too: turned back against the rink's own turn */}
      <g transform={portrait ? "rotate(90)" : undefined}>
        <circle className={"p-us" + (sel === p.id ? " selected" : "")} r={R} />
        <text className="lu-pos-t" dy="0.335em" style={shown(p).length > 1 ? { fontSize: "2.3px" } : undefined}>{shown(p)}</text>
        {/* a standing rink's bench is a column: no room for names there (they are in the list) */}
        {p.name && (onIce(p) || !portrait) && (onIce(p) && crowdedBelow(p, x, y)
          ? <text className="lu-tag" y={-R - 0.9}>{firstName(p)}</text>
          : <text className="lu-tag" y={R + 2.8}>{firstName(p)}</text>)}
      </g>
    </g>
  );

  /** A line from a substitute's seat to whom he replaces, stopping at the circle's edge. */
  const subLine = (key: string, from: [number, number], to: [number, number], live = false) => {
    const [x1, y1] = from, [x2, y2] = to;
    const d = Math.hypot(x2 - x1, y2 - y1);
    if (d < R * 2.2) return null;
    const ux = (x2 - x1) / d, uy = (y2 - y1) / d;
    return <line key={key} className={"lu-sub" + (live ? " live" : "")} markerEnd="url(#lu-arrow)"
      x1={x1 + ux * R} y1={y1 + uy * R} x2={x2 - ux * (R + 0.9)} y2={y2 - uy * (R + 0.9)} />;
  };

  const row = (p: LineupPlayer, isIce: boolean) => {
    const replaces = !isIce && p.replaces ? byId.get(p.replaces) : undefined;
    return (
      <li key={p.id} className={"lu-row" + (sel === p.id ? " sel" : "")} onClick={() => setSel(p.id)}>
        <input className={"lu-pos" + (POS_RE.test(p.pos) ? "" : " bad")} value={p.pos} maxLength={2} disabled={!canEdit}
          onChange={e => update(p.id, { pos: e.target.value.toUpperCase().replace(/[^A-ZÅÄÖ]/g, "") })}
          aria-label={t.lineup.posAria(p.name)} />
        <div className="lu-row-body">
          <div className="lu-row-main">
            <input className="field lu-name" value={p.name} maxLength={30} placeholder={canEdit ? t.lineup.name : ""} disabled={!canEdit}
              onChange={e => update(p.id, { name: e.target.value })} aria-label={`${t.lineup.name}, ${p.pos}`} />
            {canEdit && (isIce
              ? <button type="button" className="tg" onClick={e => { e.stopPropagation(); toBench(p.id); }}>{t.lineup.toBench}</button>
              : <>
                <button type="button" className="tg" onClick={e => { e.stopPropagation(); toIce(p.id); }} disabled={ice.length >= ON_ICE} title={ice.length >= ON_ICE ? t.lineup.iceFull(ON_ICE) : undefined}>{t.lineup.toIce}</button>
                <button type="button" className="icon-btn lu-x" aria-label={t.lineup.remove(p.name || p.pos)} onClick={e => { e.stopPropagation(); remove(p.id); }}><Icon name="close" /></button>
              </>)}
          </div>
          {/* whom a substitute replaces: picked here, or by dragging him onto the player */}
          {!isIce && canEdit && (
            <label className="lu-repl">
              <span>{t.board.lineupReplaces}</span>
              <select className="field" value={p.replaces ?? ""} onChange={e => setReplaces(p.id, e.target.value || null)}>
                <option value="">{t.board.lineupReplacesNone}</option>
                {ice.map(q => <option key={q.id} value={q.id}>{q.name ? `${q.pos} – ${q.name}` : q.pos}</option>)}
              </select>
            </label>
          )}
          {replaces && !canEdit && <p className="lu-subfor">{t.lineup.subFor(label(replaces))}</p>}
        </div>
      </li>
    );
  };

  const benchW = Math.min(PER_ROW, Math.max(1, bench.length)) * BENCH_GAP + 2;
  const seat = (id: string): [number, number] => benchSpot(bench.findIndex(p => p.id === id), bench.length);
  // the bench's label: left of the row, or under the column on a standing rink
  const benchLabel = portrait
    ? { at: onScreen(benchSpot(0, bench.length)[0], BENCH_Y), dy: R + 4, anchor: "middle" as const }
    : { at: [L / 2 - benchW / 2 - 1.2, BENCH_Y] as [number, number], dy: 0, anchor: "end" as const };
  const tabs: Tab[] = ["ice", "bench"];
  const onTabKey = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = tab === "ice" ? "bench" : "ice";
    setTab(next);
    document.getElementById("lu-tab-" + next)?.focus();
  };

  return (
    <>
    <header className="top">
      <div className="title">
        <Link className="back" href="/" onClick={leave}><Icon name="left" size={18} />{team ? t.board.back.team : t.board.back.mine}</Link>
        <span className="kicker">{teamName}</span>
        <h1>{t.lineup.title}</h1>
      </div>
      <div className="bar">
        {canEdit && (
          <span className={"save " + (status.busy ? "saving" : status.error ? "error" : dirty ? "dirty" : "saved")} role="status">
            {status.busy ? t.editor.saveState.saving : status.error ? status.error : bad ? t.lineup.badPos : dirty ? t.editor.saveState.dirty : t.editor.saveState.saved}
          </span>
        )}
        {/* hide the lists so the rink fills the screen (a TV); this device remembers it */}
        <button type="button" className="btn ghost lu-toggle" aria-expanded={panel} aria-controls="lu-panel" onClick={togglePanel}>
          <Icon name="panel" />{panel ? t.board.lineupHidePanel : t.board.lineupShowPanel}
        </button>
      </div>
    </header>
    {!canEdit && <p className="lu-note">{teamReadOnly ? t.lineup.readOnlyNote : t.lineup.viewerNote}</p>}
    <div className={"lineup" + (panel ? "" : " full") + (portrait ? " standing" : "")}>
      <figure className="lu-rink">
        <svg ref={svgRef} viewBox={portrait ? `-3 -4 ${viewH} ${L + 12}` :`-4 -3 ${L + 8} ${viewH}`} role="img" aria-label={t.lineup.rinkAria}
          onPointerMove={e => { if (drag) { const [x, y] = toWorld(e); setDrag({ ...drag, x, y }); } }}
          onPointerUp={drop} onPointerCancel={() => setDrag(null)}>
          <defs>
            <marker id="lu-arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" className="lu-arrow" />
            </marker>
          </defs>
          <g ref={worldRef} transform={portrait ? `matrix(0 -1 1 0 0 ${L})` : undefined}>
            <Rink portrait={portrait} sport={SPORT} zone={null} />
            <g className="lu-subs">
              {bench.map(p => {
                const to = p.replaces ? byId.get(p.replaces) : undefined;
                if (!to || !onIce(to) || drag?.id === p.id || drag?.id === to.id) return null;
                return subLine(p.id, seat(p.id), [to.x!, to.y!]);
              })}
              {/* while a substitute is dragged: from his seat to the pointer */}
              {drag && dragged && !onIce(dragged) && subLine("live", seat(dragged.id), target ? [target.x!, target.y!] : [drag.x, drag.y], true)}
            </g>
            <g className="players">
              {bench.map((p, i) => { const [x, y] = drag?.id === p.id ? [drag.x, drag.y] : benchSpot(i, bench.length); return piece(p, x, y); })}
              {ice.map(p => (drag?.id === p.id ? piece(p, drag.x, drag.y) : piece(p, p.x!, p.y!)))}
            </g>
          </g>
          {bench.length > 0 && (
            <text className="lu-bench-t" x={benchLabel.at[0]} y={benchLabel.at[1] + benchLabel.dy} dy="0.35em" textAnchor={benchLabel.anchor}>{t.lineup.bench}</text>
          )}
        </svg>
      </figure>

      {panel && (
        <aside id="lu-panel" className="lu-panel" aria-label={t.board.lineupTabs}>
          <div className="seg lu-tabs" role="tablist" aria-label={t.board.lineupTabs}>
            {tabs.map(k => (
              <button key={k} id={"lu-tab-" + k} type="button" role="tab" aria-selected={tab === k} aria-controls="lu-tabpanel" tabIndex={tab === k ? 0 : -1}
                onClick={() => setTab(k)} onKeyDown={onTabKey}>
                {k === "ice" ? t.lineup.start11 : t.lineup.subs(bench.length)}
              </button>
            ))}
          </div>
          <div id="lu-tabpanel" className="lu-panel-body" role="tabpanel" aria-labelledby={"lu-tab-" + tab}>
            {tab === "ice" ? (
              <ul>{ice.map(p => row(p, true))}</ul>
            ) : <>
              {canEdit && <p className="lu-note">{t.lineup.dragHint}</p>}
              {bench.length ? <>
                <ul>{bench.map(p => row(p, false))}</ul>
                {canEdit && <button type="button" className="btn ghost lu-add" onClick={addSub} disabled={players.length >= MAX_PLAYERS}><Icon name="plus" />{t.board.lineupAddSub}</button>}
              </> : (
                <EmptyState small title={t.lineup.noSubs}>
                  {canEdit && <button type="button" className="btn ghost lu-add" onClick={addSub} disabled={players.length >= MAX_PLAYERS}><Icon name="plus" />{t.board.lineupAddSub}</button>}
                </EmptyState>
              )}
            </>}
          </div>
        </aside>
      )}
    </div>
    </>
  );
}
