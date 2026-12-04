/* The open demo (/demo): plays live only in the visitor's browser (localStorage), never on
   the server, so the demo costs nothing and needs no account. When storage is blocked or
   throws, the plays simply live in memory for as long as the tab is open.

   The seed is one original example play (a break-out from our own half to a finish), built
   with the same rules as the editor: from step 1, runs end where the next step starts,
   passes go to a teammate where he is when the pass is played. Its texts come from the
   dictionaries, in the visitor's language at the first visit (stored text after that). */
import type { Arrow, Play, Pt, Step } from "./types";
import { bandy } from "./sports";
import { ballPoint, endState, newPlayData, stepAfter, uid } from "./play";
import { heading } from "./geom";
import { dataOf, parsePlayData } from "./schema";

export const DEMO_KEY = "lovtac:demo:plays";
export const DEMO_MAX = 10;

/** One step of the example: runs (position code → waypoints after his current place), the
    opponents' runs (index in the sport's `start.them` → waypoints) and an optional pass. */
interface Move { runs?: [string, Pt[]][]; them?: [number, Pt[]][]; pass?: string; lob?: boolean }

/* We attack towards +x (the goal at x = 105). The opponents start in the sport's shape and
   move in every step, as far as we do (their runs are no longer than ours, so the pass is not
   held up): the nearest one presses the ball, the defenders shift towards the ball side and
   follow our runners, the midfield drops back once we break through, the keeper follows the
   ball along his goal line. None of them reaches the ball before it is played, and the
   finish at the end stays open: they get there just too late. */
const SCRIPT: Move[] = [
  // the goalkeeper plays out to the left back, who drops wide; the left half sets off up the wing
  { runs: [["VB", [[17, 15], [20, 12]]], ["VH", [[32, 9], [42, 6]]]], pass: "VB",
    them: [[0, [[103.5, 31.5]]], [1, [[86, 28]]], [2, [[78, 12]]], [3, [[78, 50]]], [4, [[66, 16]]], [5, [[66, 42]]], [6, [[52, 18]]], [7, [[52, 29]]], [8, [[52, 40]]], [9, [[36, 24]]], [10, [[37, 37]]]]
  },
  // the back carries it forward and finds the left midfielder coming inside
  { runs: [["VB", [[25, 13], [30, 14]]], ["VM", [[40, 16], [44, 20]]]], pass: "VM",
    them: [[0, [[103.5, 31]]], [1, [[82, 27]]], [2, [[76, 14]]], [3, [[79, 51]]], [4, [[62, 14]]], [5, [[63, 40]]], [6, [[49, 26]]], [7, [[53, 28]]], [8, [[51, 41]]], [9, [[33, 18.5]]], [10, [[43, 36]]]]
  },
  // the midfielder draws the press and plays the left forward in behind; the right forward cuts in
  { runs: [["VM", [[48, 21], [52, 22]]], ["VT", [[65, 8], [72, 10]]], ["HT", [[68, 52], [80, 42]]], ["MM", [[50, 33], [60, 34]]]], pass: "VT",
    them: [[0, [[103.5, 31]]], [1, [[86, 24]]], [2, [[78, 16]]], [3, [[84, 47]]], [4, [[68, 22]]], [5, [[74, 38]]], [6, [[62, 23]]], [7, [[64, 27]]], [8, [[64, 43]]], [9, [[46, 24.5]]], [10, [[54, 37]]]]
  },
  // the left forward goes past his man and lifts the ball across to the far side
  { runs: [["VT", [[80, 7], [88, 8]]], ["HT", [[88, 42], [94, 40]]], ["MM", [[70, 30], [78, 28]]]], pass: "HT", lob: true,
    them: [[0, [[103.5, 33.5]]], [1, [[88, 31]]], [2, [[86, 15]]], [3, [[90, 47]]], [4, [[84, 19]]], [5, [[86, 38]]], [6, [[76, 20]]], [7, [[82, 24]]], [8, [[78, 47]]], [9, [[58, 26]]], [10, [[64, 36]]]]
  },
  // the right forward takes it towards goal
  { runs: [["HT", [[97, 38], [99, 35]]], ["MM", [[86, 27], [90, 26]]]],
    them: [[0, [[103.5, 34]]], [1, [[94, 34.5]]], [2, [[91, 13]]], [3, [[95, 45]]], [4, [[93, 18]]], [5, [[91, 42]]], [6, [[86, 21]]], [7, [[94, 22]]], [8, [[88, 46]]], [9, [[70, 28]]], [10, [[76, 36]]]]
  },
];

/** The example play, with names and step texts in the visitor's language (one text per step: SCRIPT.length + 1). */
export function seedPlay(name: string, texts: readonly string[]): Play {
  const data = newPlayData(bandy);
  const idOf = (code: string) => data.pieces.find(p => p.side === "us" && p.label === code)!.id;
  const themId = data.pieces.filter(p => p.side === "them").map(p => p.id);
  const steps: Step[] = [data.steps[0]];
  SCRIPT.forEach((m, k) => {
    let s = steps[k];
    const run = (id: string, way: Pt[]): Arrow => {
      const p = s.pos[id];
      return { id: uid(), kind: id === s.ball.holder ? "drib" : "run", piece: id, pts: [[p.x, p.y], ...way] };
    };
    const arrows: Arrow[] = [
      ...(m.runs ?? []).map(([code, way]) => run(idOf(code), way)),
      ...(m.them ?? []).map(([i, way]) => run(themId[i], way)),
    ];
    s = { ...s, arrows };
    if (m.pass) {
      // like the editor: the pass leaves after the step's runs, straight to where the receiver is then
      const end = endState(s, data.pieces);
      const rec = idOf(m.pass);
      const from = ballPoint(s.ball, end.pos);
      const to: Pt = [end.pos[rec].x, end.pos[rec].y];
      const passer = s.ball.holder;
      if (passer && !arrows.some(a => a.piece === passer)) {
        // a passer standing still faces the pass
        s = { ...s, pos: { ...s.pos, [passer]: { ...s.pos[passer], dir: Math.round(heading(from, to)) } } };
      }
      s = { ...s, arrows: [...arrows, { id: uid(), kind: "pass", piece: null, pts: [from, to], ...(m.lob ? { lob: true } : {}) }] };
    }
    steps[k] = s;
    steps.push(stepAfter(steps, k, data.pieces)); // everyone starts where this step's moves end
  });
  return {
    ...data,
    steps: steps.map((s, i) => ({ ...s, text: texts[i] ?? "" })),
    id: uid(),
    name,
    updatedAt: new Date().toISOString(),
  };
}

/** A new play from the sport's start formation. */
export function newDemoPlay(name: string): Play {
  return { ...newPlayData(bandy), id: uid(), name, updatedAt: new Date().toISOString() };
}

/* ---------- premium in the demo: 30 days from the first visit in this browser ---------- */
export const DEMO_START_KEY = "lovtac:demo:start";
export const DEMO_PREMIUM_DAYS = 30;
const DAY_MS = 86_400_000;

/** Days of premium left at `now` for a demo first visited at `start` (both ms): 30 on the
    first day (the first 24 hours), 1 on the 30th, then 0 for good. */
export function demoDaysLeft(start: number, now: number): number {
  const gone = Math.floor((now - start) / DAY_MS);
  return Math.max(0, Math.min(DEMO_PREMIUM_DAYS, DEMO_PREMIUM_DAYS - gone));
}

/** When this browser first opened the demo (ms), stored on the first call. A missing, damaged
    or future value starts the count now; blocked storage: every visit is the first. */
export function demoStart(now = Date.now()): number {
  try {
    const at = Date.parse(localStorage.getItem(DEMO_START_KEY) ?? "");
    if (Number.isFinite(at) && at <= now) return at;
    localStorage.setItem(DEMO_START_KEY, new Date(now).toISOString());
  } catch { /* blocked */ }
  return now;
}

/* ---------- storage: this browser only ---------- */
let memory: Play[] | null = null; // what the tab has when storage is blocked

/** Stored plays that still parse; anything else is dropped. */
export function cleanPlays(v: unknown): Play[] {
  if (!Array.isArray(v)) return [];
  const out: Play[] = [];
  for (const x of v) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    if (typeof o.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(o.id) || out.some(p => p.id === o.id)) continue;
    const data = parsePlayData(dataOf(o));
    if (!data) continue;
    const name = typeof o.name === "string" ? o.name.slice(0, 80) : "";
    const updatedAt = typeof o.updatedAt === "string" ? o.updatedAt : new Date(0).toISOString();
    out.push({ ...data, id: o.id, name, updatedAt });
    if (out.length >= DEMO_MAX) break;
  }
  return out;
}

/** The visitor's demo plays; on the first visit (nothing stored yet) the example play. */
export function loadPlays(seed: () => Play): Play[] {
  let raw: string | null;
  try { raw = localStorage.getItem(DEMO_KEY); } catch { return (memory ??= [seed()]); }
  if (raw === null) return savePlays(memory ?? [seed()]);
  try { return (memory = cleanPlays(JSON.parse(raw))); } catch { return savePlays([seed()]); } // unreadable: start over
}

/** Keep the plays (in memory always, in storage when it works). */
export function savePlays(plays: Play[]): Play[] {
  memory = plays.slice(0, DEMO_MAX);
  try { localStorage.setItem(DEMO_KEY, JSON.stringify(memory)); } catch { /* blocked or full: memory only */ }
  return memory;
}
