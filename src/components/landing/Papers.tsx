"use client";
/* The old way, as it hangs in a dressing room: three A3 sheets taped to the wall, drawn in
   marker. Each sheet is a moment of the same example play the rest of the page shows (its
   real positions and arrows), drawn by hand: wobbly lines, our players as rings, theirs as
   crosses, every arrow of the sheet at once.

   Everything is computed from a seeded random generator with plain arithmetic only (no
   Math.sin/cos, whose last digits may differ between engines), so the server and every
   browser draw the very same strokes. Units are millimetres of an A3 sheet (420 × 297). */
import { useId, useMemo } from "react";
import type { Play, Pt, Step } from "@/lib/types";

const W = 420, H = 297;           // A3, landscape
const S = 3.08;                   // mm of paper per metre of ice
const OX = 48, OY = 47;           // where the rink's corner (0, 0) lands on the paper
const RING = 7.4;                 // a player's ring, mm
// cos/sin of the fixed angles used (written out so every engine gets the same numbers)
const C15 = 0.9659258262890683, S15 = 0.25881904510252074;
const C28 = 0.8829475928589269, S28 = 0.4694715627858908;

interface Sheet {
  /** The play's steps drawn on this sheet, all arrows at once. */
  steps: number[];
  /** How many of our players and of theirs the coach bothered to draw. */
  us: number;
  them: number;
  seed: number;
  goalAreas: boolean;
  spots: boolean;
  curl: boolean;
  /** The whole drawing sits a little crooked on the sheet (deg). */
  tilt: number;
  /** Masking tape: x along the top edge (mm), angle (deg). */
  tape: [number, number][];
}

const SHEETS: Sheet[] = [
  { steps: [0, 1], us: 7, them: 6, seed: 7, goalAreas: true, spots: false, curl: false, tilt: -0.9, tape: [[16, -38], [404, 41]] },
  { steps: [2], us: 7, them: 7, seed: 19, goalAreas: false, spots: false, curl: false, tilt: 0.6, tape: [[208, 3]] },
  { steps: [3, 4], us: 6, them: 5, seed: 31, goalAreas: true, spots: true, curl: true, tilt: 0.4, tape: [[12, -50], [318, 4]] },
];

/* ---------- a pen that never draws the same line twice ---------- */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const f = (v: number) => String(Math.round(v * 10) / 10);
const len = (a: Pt, b: Pt) => { const x = b[0] - a[0], y = b[1] - a[1]; return Math.sqrt(x * x + y * y); };
const unit = (a: Pt, b: Pt): Pt => { const d = len(a, b) || 1; return [(b[0] - a[0]) / d, (b[1] - a[1]) / d]; };
const rot = (v: Pt, c: number, s: number): Pt => [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
const toPaper = (x: number, y: number): Pt => [OX + x * S, OY + y * S];

/** Chaikin corner cutting: a smooth curve through hand-placed waypoints. */
function smooth(pts: Pt[], times: number): Pt[] {
  let p = pts;
  for (let k = 0; k < times && p.length > 2; k++) {
    const out: Pt[] = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const [a, b] = [p[i], p[i + 1]];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    out.push(p[p.length - 1]);
    p = out;
  }
  return p;
}

/** Points every `step` mm along a polyline. */
function resample(pts: Pt[], step: number): Pt[] {
  const out: Pt[] = [pts[0]];
  let carry = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], d = len(a, b);
    let t = step - carry;
    while (t <= d) { out.push([a[0] + (b[0] - a[0]) * t / d, a[1] + (b[1] - a[1]) * t / d]); t += step; }
    carry = d - (t - step);
  }
  const last = pts[pts.length - 1];
  if (len(out[out.length - 1], last) > step * 0.3) out.push(last);
  else out[out.length - 1] = last;
  return out;
}

/** A path through points, rounded at every point (quadratic midpoints). */
function curveD(p: Pt[]): string {
  if (p.length < 3) return `M${f(p[0][0])} ${f(p[0][1])}` + p.slice(1).map(q => `L${f(q[0])} ${f(q[1])}`).join("");
  let d = `M${f(p[0][0])} ${f(p[0][1])}`;
  for (let i = 1; i < p.length - 1; i++) {
    const m: Pt = [(p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2];
    d += `Q${f(p[i][0])} ${f(p[i][1])} ${f(m[0])} ${f(m[1])}`;
  }
  const z = p[p.length - 1];
  return d + `L${f(z[0])} ${f(z[1])}`;
}

class Pen {
  r: () => number;
  constructor(seed: number) { this.r = random(seed); }
  /** Uniform in [-a, a]. */
  n(a: number) { return (this.r() * 2 - 1) * a; }

  /** A stroke along a polyline: drifts sideways a little, overshoots its ends. */
  line(pts: Pt[], { wob = 0.8, over = 1.6, round = 2, wave = 0 }: { wob?: number; over?: number; round?: number; wave?: number } = {}): string {
    let p = smooth(pts, round);
    if (over) {
      const a = unit(p[1], p[0]), b = unit(p[p.length - 2], p[p.length - 1]);
      const oa = this.r() * over, ob = this.r() * over;
      p = [[p[0][0] + a[0] * oa, p[0][1] + a[1] * oa], ...p.slice(1, -1), [p[p.length - 1][0] + b[0] * ob, p[p.length - 1][1] + b[1] * ob]];
    }
    p = resample(p, wave ? 1.2 : 4);
    // smooth sideways drift: random values every ~22 mm, eased in between
    const knots = Array.from({ length: Math.ceil(p.length * (wave ? 1.2 : 4) / 22) + 2 }, () => this.n(1));
    let dist = 0;
    const out = p.map((q, i) => {
      if (i > 0) dist += len(p[i - 1], q);
      const k = dist / 22, j = Math.floor(k), t = k - j, e = t * t * (3 - 2 * t);
      let off = (knots[j] * (1 - e) + knots[j + 1] * e) * wob;
      if (wave) {
        // a dribble: a squiggle of parabolic half-waves, straight for its last few mm
        const total = (p.length - 1) * 1.2;
        const ph = (dist / 5) % 1;
        const w = ph < 0.5 ? 16 * ph * (0.5 - ph) : -16 * (ph - 0.5) * (1 - ph);
        off += dist < total - 7 ? w * wave : 0;
      }
      const a = p[Math.max(0, i - 1)], b = p[Math.min(p.length - 1, i + 1)];
      const u = unit(a, b);
      return [q[0] - u[1] * off, q[1] + u[0] * off] as Pt;
    });
    return curveD(out);
  }

  /** A ring drawn in one go: not quite round, the end runs past the start. */
  ring(c: Pt, r: number): string {
    let v: Pt = [1, 0];
    for (let k = Math.floor(this.r() * 24); k > 0; k--) v = rot(v, C15, S15);
    const squash = 1 + this.n(0.1), drift = 0.05 + this.r() * 0.08, n = 24 + 2 + Math.floor(this.r() * 2);
    const pts: Pt[] = [];
    for (let i = 0; i <= n; i++) {
      const rr = r * (1 + this.n(0.04) + drift * i / n);
      pts.push([c[0] + v[0] * rr * squash, c[1] + v[1] * rr]);
      v = rot(v, C15, S15);
    }
    return curveD(pts);
  }

  /** Part of a circle, from vector `from`, `n` steps of 15° (for the penalty areas). */
  arc(c: Pt, r: number, from: Pt, n: number): string {
    let v = from;
    const pts: Pt[] = [];
    for (let i = 0; i <= n; i++) { pts.push([c[0] + v[0] * r, c[1] + v[1] * r]); v = rot(v, C15, S15); }
    return this.line(pts, { wob: 0.9, over: 2, round: 1 });
  }

  /** An opponent: two quick strokes. */
  cross(c: Pt, h: number): string[] {
    const j = () => this.n(1.1);
    return [
      this.line([[c[0] - h + j(), c[1] - h + j()], [c[0] + h + j(), c[1] + h + j()]], { wob: 0.4, over: 0 }),
      this.line([[c[0] + h + j(), c[1] - h + j()], [c[0] - h + j(), c[1] + h + j()]], { wob: 0.4, over: 0 }),
    ];
  }

  /** An open arrowhead at `tip`, pointing along `dir`. */
  head(tip: Pt, dir: Pt, size = 8.5): string {
    const back: Pt = [-dir[0], -dir[1]];
    const a = rot(back, C28, S28), b = rot(back, C28, -S28);
    const sa = size + this.n(1.2), sb = size + this.n(1.2);
    return `M${f(tip[0] + a[0] * sa)} ${f(tip[1] + a[1] * sa)}L${f(tip[0])} ${f(tip[1])}L${f(tip[0] + b[0] * sb)} ${f(tip[1] + b[1] * sb)}`;
  }
}

/* a sheet's number, in the corner, drawn like the rest (glyphs in a 10 × 20 box) */
const DIGITS: Pt[][] = [
  [[1, 5], [5.5, 0], [5.5, 20]],
  [[0, 5], [1.5, 1], [5, 0], [9, 1.5], [10, 5], [8, 10], [0, 20], [11, 20]],
  [[0, 2], [4, 0], [8, 1], [9.5, 4.5], [7.5, 8], [3.5, 9.5], [8, 10.5], [10, 14], [9, 18], [5, 20], [0, 18.5]],
];

interface Drawn { rink: string[]; us: string[]; them: string[]; runs: string[]; passes: string[]; ball: Pt | null; num: string[] }

function draw(play: Play, sh: Sheet, k: number): Drawn {
  const pen = new Pen(sh.seed);
  const steps: Step[] = sh.steps.map(i => play.steps[i]).filter(Boolean);
  const first = steps[0];
  const d: Drawn = { rink: [], us: [], them: [], runs: [], passes: [], ball: null, num: [] };
  if (!first) return d;

  /* the rink: four strokes that cross at the corners, the middle, the areas, the goals */
  const P = (x: number, y: number) => toPaper(x, y);
  d.rink.push(
    pen.line([P(0, 0), P(52, 0), P(105, 0)], { wob: 1.5, over: 4 }),
    pen.line([P(105, 0), P(105, 65)], { wob: 1.2, over: 3.5 }),
    pen.line([P(105, 65), P(52, 65), P(0, 65)], { wob: 1.5, over: 4 }),
    pen.line([P(0, 65), P(0, 0)], { wob: 1.2, over: 3.5 }),
    pen.line([P(52.5, 0), P(52.5, 65)], { wob: 1.2, over: 2 }),
    pen.ring(P(52.5, 32.5), 5 * S),
  );
  for (const r of sh.goalAreas ? [17, 5] : [17]) {
    d.rink.push(pen.arc(P(0, 32.5), r * S, [0, -1], 12), pen.arc(P(105, 32.5), r * S, [0, 1], 12));
  }
  for (const [gx, dx] of [[0, -1], [105, 1]] as const) {
    const a = P(gx, 30.75), b = P(gx, 34.25), o = 2 * S * dx;
    d.rink.push(pen.line([a, [a[0] + o, a[1]], [b[0] + o, b[1]], b], { wob: 0.3, over: 0, round: 0 }));
  }
  if (sh.spots) for (const x of [12, 52.5, 93]) d.rink.push(pen.ring(P(x, 32.5), 0.7));

  /* who is drawn: everyone who moves on the sheet, the ball carrier, then whoever stands nearest */
  const us = play.pieces.filter(p => p.side === "us"), them = play.pieces.filter(p => p.side === "them");
  const arrows = steps.flatMap(s => s.arrows);
  const movers = new Set(arrows.flatMap(a => (a.piece ? [a.piece] : [])));
  if (first.ball.holder) movers.add(first.ball.holder);
  const at = (id: string): Pt => [first.pos[id].x, first.pos[id].y];
  const centre = (pts: Pt[]): Pt => [pts.reduce((s, q) => s + q[0], 0) / pts.length, pts.reduce((s, q) => s + q[1], 0) / pts.length];
  const mid = centre([...movers].filter(id => first.pos[id]).map(at));
  const near = (c: Pt) => (a: string, b: string) => len(at(a), c) - len(at(b), c);
  const ours = [...us.filter(p => movers.has(p.id)).map(p => p.id), ...us.filter(p => !movers.has(p.id)).map(p => p.id).sort(near(mid))]
    .filter(id => first.pos[id]).slice(0, Math.max(sh.us, movers.size));
  const action = centre(arrows.flatMap(a => a.pts));
  const theirs = them.map(p => p.id).filter(id => first.pos[id]).sort(near(action)).slice(0, sh.them);

  const spot = new Map<string, Pt>();
  for (const id of ours) {
    const c = P(at(id)[0] + pen.n(0.8), at(id)[1] + pen.n(0.8));
    spot.set(id, c);
    d.us.push(pen.ring(c, RING + pen.n(0.6)));
  }
  for (const id of theirs) d.them.push(...pen.cross(P(at(id)[0] + pen.n(0.8), at(id)[1] + pen.n(0.8)), 5.2 + pen.n(0.6)));

  /* arrows: runs solid, dribbles squiggly, passes dashed; each starts off the ring it leaves */
  for (const a of arrows) {
    let pts = a.pts.map(q => P(q[0], q[1]));
    if (pts.length < 2) continue;
    const fromRing = a.piece && spot.has(a.piece) && len(at(a.piece) as Pt, a.pts[0]) < 0.5;
    const cut = a.kind === "pass" ? 3 : fromRing ? RING + 1.5 : 2.5;
    const u0 = unit(pts[0], pts[1]);
    pts = [[pts[0][0] + u0[0] * cut, pts[0][1] + u0[1] * cut], ...pts.slice(1)];
    if (a.kind === "pass") {
      const z = pts[pts.length - 1], back = unit(z, pts[0]);
      pts = [pts[0], [z[0] + back[0] * 3, z[1] + back[1] * 3]];
      if (a.lob) {
        // a lifted ball: drawn as a bow
        const m: Pt = [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2], u = unit(pts[0], pts[1]), l = len(pts[0], pts[1]) * 0.18;
        pts = [pts[0], [m[0] + u[1] * l, m[1] - u[0] * l], pts[1]];
      }
    }
    const line = pen.line(pts, { wob: 0.7, over: 0, wave: a.kind === "drib" ? 1.5 : 0, round: a.kind === "pass" && !a.lob ? 0 : 2 });
    const sm = smooth(pts, 2), tip = sm[sm.length - 1];
    const head = pen.head(tip, unit(sm[Math.max(0, sm.length - 3)], tip));
    (a.kind === "pass" ? d.passes : d.runs).push(line, head);
  }
  if (first.ball.holder && spot.has(first.ball.holder)) {
    const c = spot.get(first.ball.holder)!;
    d.ball = [c[0] + RING * 0.75, c[1] + RING * 0.95];
  }

  /* the sheet's number, top left, in red */
  const g = DIGITS[k] ?? DIGITS[0];
  const o: Pt = [33 + pen.n(3), 11 + pen.n(2)];
  d.num.push(pen.line(g.map(q => [o[0] + q[0] * 1.05, o[1] + q[1] * 1.05] as Pt), { wob: 0.25, over: 0.6, round: 1 }));
  d.num.push(pen.line([[o[0] - 2, o[1] + 25], [o[0] + 14, o[1] + 24.5]], { wob: 0.3, over: 1 }));
  return d;
}

/** A strip of masking tape over the top edge, torn at both ends. */
function tapeD(seed: number): string {
  const r = random(seed), w = 58, h = 17;
  const pts: Pt[] = [[0, 0], [w, 0]];
  for (let i = 1; i < 6; i++) pts.push([w + (i % 2 ? 2 : -1) * (0.6 + r() * 1.6), h * i / 6]);
  pts.push([w, h], [0, h]);
  for (let i = 5; i > 0; i--) pts.push([(i % 2 ? -2 : 1) * (0.6 + r() * 1.6), h * i / 6]);
  return "M" + pts.map(q => `${f(q[0] - w / 2)} ${f(q[1] - h / 2)}`).join("L") + "Z";
}

function PaperSheet({ play, sheet, k }: { play: Play; sheet: Sheet; k: number }) {
  const id = useId().replace(/:/g, "");
  const d = useMemo(() => draw(play, sheet, k), [play, sheet, k]);
  const c = 42; // the curled corner, bottom right
  const edge = sheet.curl ? `M0 0H${W}V${H - c}L${W - c} ${H}H0Z` : `M0 0H${W}V${H}H0Z`;
  return (
    <svg className="paper" viewBox={`-8 -12 ${W + 16} ${H + 20}`} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${id}p`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fbf9f3" />
          <stop offset="1" stopColor="#eeeadf" />
        </linearGradient>
        <linearGradient id={`${id}c`} x1="1" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#cfc7b3" />
          <stop offset=".55" stopColor="#f1ede2" />
          <stop offset="1" stopColor="#faf8f1" />
        </linearGradient>
        {/* marker on paper: the edges bleed a little */}
        <filter id={`${id}i`} x="-2%" y="-2%" width="104%" height="104%">
          <feTurbulence type="fractalNoise" baseFrequency=".55" numOctaves="2" seed={sheet.seed} result="n" />
          <feDisplacementMap in="SourceGraphic" in2="n" scale="1.3" />
        </filter>
      </defs>
      <path d={edge} fill={`url(#${id}p)`} />
      <g className="ink" filter={`url(#${id}i)`} transform={`rotate(${sheet.tilt} ${W / 2} ${H / 2})`}>
        <g className="ink-black">{d.rink.map((p, i) => <path key={i} d={p} />)}</g>
        <g className="ink-black ink-x">{d.them.map((p, i) => <path key={i} d={p} />)}</g>
        <g className="ink-blue">{d.us.map((p, i) => <path key={i} d={p} />)}</g>
        <g className="ink-blue ink-run">{d.runs.map((p, i) => <path key={i} d={p} />)}</g>
        <g className="ink-blue ink-pass">{d.passes.map((p, i) => <path key={i} d={p} className={i % 2 ? "" : "dash"} />)}</g>
        {d.ball && <circle className="ink-dot" cx={f(d.ball[0])} cy={f(d.ball[1])} r="2.8" />}
        <g className="ink-red">{d.num.map((p, i) => <path key={i} d={p} />)}</g>
      </g>
      {sheet.curl && (
        <>
          <path d={`M${W} ${H - c}C${W - 9} ${H - c + 5} ${W - 22} ${H - c + 3} ${W - c - 2} ${H - c - 3}C${W - c + 4} ${H - 20} ${W - c + 2} ${H - 9} ${W - c} ${H}Z`} fill="rgba(40,30,10,.16)" transform="translate(3 4)" />
          <path d={`M${W} ${H - c}C${W - 9} ${H - c + 5} ${W - 22} ${H - c + 3} ${W - c - 2} ${H - c - 3}C${W - c + 4} ${H - 20} ${W - c + 2} ${H - 9} ${W - c} ${H}Z`} fill={`url(#${id}c)`} />
        </>
      )}
      {sheet.tape.map(([x, a], i) => (
        <path key={i} className="tape" d={tapeD(sheet.seed * 7 + i)} transform={`translate(${x} ${i % 2 ? -1 : 1}) rotate(${a})`} />
      ))}
    </svg>
  );
}

export default function Papers({ play, label }: { play: Play; label: string }) {
  return (
    <div className="papers" role="img" aria-label={label}>
      {SHEETS.map((s, k) => <PaperSheet key={k} play={play} sheet={s} k={k} />)}
    </div>
  );
}
