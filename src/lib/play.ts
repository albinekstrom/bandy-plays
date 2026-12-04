/* Pure play logic: creating plays, resolving positions, animating between steps.
   Shared by the editor (client) and the server. */
import type { Arrow, ArrowKind, Ball, Piece, PlayData, Pos, Pt, Step } from "./types";
import { DEFAULT_SPORT, type Sport } from "./sports";
import { along, clamp, curvePts, spline, dist, ease, heading, lerp, lerpAngle, measurePath, samplePath, polyLength } from "./geom";

export const uid = () =>
  globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36);

/** A new play; `start` is our players' places (the team's lineup), else the sport's default shape. */
export function newPlayData(sport: Sport = DEFAULT_SPORT, start: [string, number, number][] = sport.start.us): PlayData {
  const pieces: Piece[] = [];
  const pos: Record<string, Pos> = {};
  for (const [label, x, y] of start) {
    const id = uid();
    pieces.push({ id, side: "us", label });
    pos[id] = { x, y, dir: 0 };
  }
  sport.start.them.forEach(([x, y]) => {
    const id = uid();
    pieces.push({ id, side: "them", label: "" });
    pos[id] = { x, y, dir: 180 };
  });
  // the goalkeeper (the sport's first start position) starts with the ball
  const mv = (pieces.find(p => p.label === sport.start.us[0]?.[0]) ?? pieces[0]).id;
  return { sport: sport.id, pieces, steps: [{ id: uid(), text: "", pos, ball: { holder: mv, x: pos[mv].x, y: pos[mv].y }, arrows: [] }] };
}

export const CARRY = 1.2; // ball sits this far in front of its holder

export function carried(p: Pos): Pt {
  const a = (p.dir * Math.PI) / 180;
  return [p.x + Math.cos(a) * CARRY, p.y + Math.sin(a) * CARRY];
}

export function ballPoint(ball: Ball, pos: Record<string, Pos>): Pt {
  const h = ball.holder && pos[ball.holder];
  return h ? carried(h) : [ball.x, ball.y];
}

/* ---------- motion between two steps ----------
   Everyone skates at the same speed, so short runs finish early.
   Players face the way they skate, then turn to the direction set
   for the next step. A pass is its own phase between two steps:
   it leaves once every run in the step is done. */

export const SKATE = 6;   // m per second on screen
export const BALL_SPEED = 20;
export const LOB_SPEED = 14; // a lob hangs in the air a little longer
export const TURN = 0.35; // seconds to turn on the spot

/** How an arrow reads: only the ball holder can dribble, so his run is a dribble and anyone else's is a run. */
export function arrowKind(a: Arrow, step: Step): ArrowKind {
  if (a.kind === "pass") return "pass";
  return a.piece && a.piece === step.ball.holder ? "drib" : "run";
}

const moveArrow = (s: Step, id: string) => s.arrows.find(r => r.kind !== "pass" && r.piece === id);

/** Sampled path of an arrow, with ends pinned to where things are in step k and k+1. */
export function arrowCurve(a: Arrow, step: Step, next: Step | undefined): Pt[] {
  if (a.kind === "pass") {
    const to = next ? ballPoint(next.ball, next.pos) : a.pts[a.pts.length - 1];
    const from = passOrigin(step, next);
    return a.lob ? lobArc(from, to) : curvePts(from, to, null);
  }
  const p = a.piece ? step.pos[a.piece] : undefined;
  const q = a.piece ? next?.pos[a.piece] : undefined;
  const from: Pt = p ? [p.x, p.y] : a.pts[0];
  const to: Pt = q ? [q.x, q.y] : a.pts[a.pts.length - 1];
  if (a.ctrl) return curvePts(from, to, a.ctrl);
  return spline([from, ...a.pts.slice(1, -1), to]);
}

/** Where the ball leaves from: in front of the passer at the moment the pass is played,
    taken from the same movement plan that animates him (so the ball never jumps at release).
    Without a next step there is no plan yet: from where the ball is now. */
export function passOrigin(step: Step, next: Step | undefined): Pt {
  return next ? plan(step, next).pass?.path[0] ?? ballPoint(step.ball, step.pos) : ballPoint(step.ball, step.pos);
}

/** How high (in metres on the board, drawn towards the top) a lob's arc bows: longer lobs bow more. */
export const lobHeight = (len: number) => clamp(len * 0.2, 1.5, 8);

/** A lob seen from above: the straight line bowed up into an arc. The ball flies along this arc. */
export function lobArc(from: Pt, to: Pt, n = 24): Pt[] {
  const h = lobHeight(dist(from, to));
  return Array.from({ length: n + 1 }, (_, i) => {
    const u = i / n;
    return [lerp(from[0], to[0], u), lerp(from[1], to[1], u) - h * Math.sin(Math.PI * u)] as Pt;
  });
}

/* ---------- the play is built in order, from step 1 ----------
   Nobody teleports: a player stands where his runs took him. Only someone who hasn't
   skated yet can be placed, and then from step 1 up to his first run. */

/** Has the player skated (or dribbled) in a step before k? Then only runs move him. */
export function skatedBefore(steps: Step[], k: number, id: string): boolean {
  return steps.slice(0, k).some(s => s.arrows.some(a => a.kind !== "pass" && a.piece === id));
}

/** Place a player from step 1 up to and including the step where he first skates. */
export function placeFromStart(steps: Step[], id: string, to: { x: number; y: number }): Step[] {
  const out = steps.slice();
  for (let j = 0; j < out.length; j++) {
    const cur = out[j].pos[id];
    if (!cur) break;
    out[j] = { ...out[j], pos: { ...out[j].pos, [id]: { ...cur, x: to.x, y: to.y } } };
    if (out[j].arrows.some(a => a.kind !== "pass" && a.piece === id)) break;
  }
  return out;
}

/** Points to reshape a run with: its own waypoints when it has a few, otherwise points
    spread along the curve (one per ~6 m), so moving one keeps the rest of the run as drawn. */
export function runHandles(a: Arrow, step: Step, next: Step | undefined): Pt[] {
  const inner = a.ctrl ? [] : a.pts.slice(1, -1);
  if (inner.length >= 1 && inner.length <= 8) return inner;
  const curve = arrowCurve(a, step, next);
  const k = clamp(Math.round(polyLength(curve) / 6), 1, 8);
  return Array.from({ length: k }, (_, i) => along(curve, (i + 1) / (k + 1)));
}

/** The ball holder's run in a step, if he skates (dribbles). */
export const holderRun = (step: Step) => (step.ball.holder ? moveArrow(step, step.ball.holder) : undefined);

/** The way a player moves to the next step without a drawn run: straight, or through the
    step's `glide` points for him (the automatic opponents' curved runs, src/lib/defence.ts).
    Points that would make it much longer than the straight way (stale after an edit by an
    older version) are ignored, so they can never stretch the step. */
export function glidePath(from: Pt, via: Pt[] | undefined, to: Pt): Pt[] {
  const straight = curvePts(from, to, null);
  if (!Array.isArray(via) || !via.length || via.length > 8) return straight;
  const curved = spline([from, ...via, to]);
  return polyLength(curved) <= dist(from, to) * 1.6 + 0.5 ? curved : straight;
}

interface Mover { path: ReturnType<typeof measurePath>; dur: number; startDir: number; endDir: number }
export interface Plan {
  a: Step;
  b: Step;
  T: number;
  movers: Record<string, Mover>;
  /** Straight segment on the ice. The lob height is applied separately. */
  pass: { path: [Pt, Pt]; start: number; flight: number; lob: boolean; height: number } | null;
}

/* Passes are their own phase after every run in the step (a deliberate change from the older
   per-step `passAt`, which let a pass leave during the passer's run; saved plays keep the
   field, but it no longer affects playback). */
export function plan(a: Step, b: Step): Plan {
  const movers: Record<string, Mover> = {};
  let T = 0.8, lastSkate = 0;
  for (const id of Object.keys(a.pos)) {
    const p = a.pos[id], q = b.pos[id] ?? p;
    const arrow = moveArrow(a, id);
    const moved = dist([p.x, p.y], [q.x, q.y]) > 0.05;
    const path = arrow ? arrowCurve(arrow, a, b) : moved ? glidePath([p.x, p.y], a.glide?.[id], [q.x, q.y]) : [[p.x, p.y] as Pt];
    const measured = measurePath(path);
    const dur = measured.length / SKATE;
    lastSkate = Math.max(lastSkate, dur);
    movers[id] = { path: measured, dur, startDir: p.dir, endDir: q.dir };
    T = Math.max(T, dur + TURN);
  }
  let pass: Plan["pass"] = null;
  const arrow = a.arrows.find(r => r.kind === "pass");
  if (arrow) {
    // the pass is its own phase: it leaves once everyone has skated, from in front of the passer
    // wherever his movement (drawn run or not) has taken him by then
    const start = lastSkate;
    const passer = a.ball.holder;
    const from = passer && movers[passer] ? carried(moverAt(movers[passer], start)) : ballPoint(a.ball, a.pos);
    const to = ballPoint(b.ball, b.pos);
    const path: [Pt, Pt] = [from, to];
    const lob = !!arrow.lob;
    const length = dist(from, to);
    const flight = Math.max(0.25, length / (lob ? LOB_SPEED : BALL_SPEED));
    pass = { path, start, flight, lob, height: lob ? lobHeight(length) : 0 };
    T = Math.max(T, start + flight + 0.2);
  }
  return { a, b, T, movers, pass };
}

function moverAt(m: Mover, t: number): Pos {
  const { points, length } = m.path;
  if (length < 0.05) {
    const [x, y] = points[0];
    return { x, y, dir: lerpAngle(m.startDir, m.endDir, clamp(t / TURN, 0, 1)) };
  }
  const u = ease(clamp(t / m.dur, 0, 1));
  const [x, y] = samplePath(m.path, u);
  const n = points.length;
  if (t < m.dur) {
    const tan = heading(samplePath(m.path, Math.max(0, u - 0.02)), samplePath(m.path, Math.min(1, u + 0.02)));
    return { x, y, dir: lerpAngle(m.startDir, tan, clamp(t / TURN, 0, 1)) };
  }
  const endTan = heading(points[n - 2], points[n - 1]);
  return { x, y, dir: lerpAngle(endTan, m.endDir, clamp((t - m.dur) / TURN, 0, 1)) };
}

/** Where everything is t seconds into the move from step a to step b. */
export function frameAt(pl: Plan, t: number): Frame {
  const pos: Record<string, Pos> = {};
  for (const id of Object.keys(pl.movers)) pos[id] = moverAt(pl.movers[id], t);
  const { a, b, pass } = pl;
  let ball: Pt;
  let lift = 0, arc = 0;
  if (pass) {
    const passer = a.ball.holder, rec = b.ball.holder;
    if (t < pass.start) ball = passer && pos[passer] ? carried(pos[passer]) : ballPoint(a.ball, a.pos);
    else if (t < pass.start + pass.flight) {
      const u = (t - pass.start) / pass.flight;
      const [from, to] = pass.path;
      ball = [lerp(from[0], to[0], u), lerp(from[1], to[1], u)];
      if (pass.lob) { // up and down again over the players, drawn along the arc
        lift = Math.sin(Math.PI * u);
        arc = lift * pass.height;
      }
    }
    else ball = rec && pos[rec] ? carried(pos[rec]) : pass.path[1];
  } else if (a.ball.holder && a.ball.holder === b.ball.holder && pos[a.ball.holder]) {
    ball = carried(pos[a.ball.holder]);
  } else {
    const s = ballPoint(a.ball, a.pos), e = ballPoint(b.ball, b.pos), u = ease(clamp(t / pl.T, 0, 1));
    ball = [lerp(s[0], e[0], u), lerp(s[1], e[1], u)];
  }
  return { pos, ball, lift, arc };
}

export interface Frame {
  pos: Record<string, Pos>;
  ball: Pt;
  /** Height of a lobbed ball, 0 (on the ice) to 1 (top of the arc). */
  lift?: number;
  /** For the top view: how far up the board a lob is drawn above its spot on the ice (metres). */
  arc?: number;
}

export function stillFrame(step: Step): Frame {
  return { pos: step.pos, ball: ballPoint(step.ball, step.pos) };
}

/** The nearest piece within reach of a point, optionally limited to one side. */
export function nearestPiece(pieces: Piece[], pos: Record<string, Pos>, p: Pt, reach: number, side?: "us" | "them") {
  let best: string | null = null, bd = reach;
  for (const pc of pieces) {
    if (side && pc.side !== side) continue;
    const q = pos[pc.id];
    if (!q) continue;
    const d = dist(p, [q.x, q.y]);
    if (d < bd) { bd = d; best = pc.id; }
  }
  return best;
}

export function copyStep(s: Step): Step {
  return {
    id: uid(),
    text: "",
    pos: Object.fromEntries(Object.entries(s.pos).map(([k, v]) => [k, { ...v }])),
    ball: { ...s.ball },
    arrows: [],
  };
}

/** A new step to follow step k: everyone starts where step k's moves end. */
export function stepAfter(steps: Step[], k: number, pieces: Piece[]): Step {
  const cur = steps[k];
  if (cur.arrows.length && steps[k + 1]) return copyStep(steps[k + 1]);
  if (!cur.arrows.length) return copyStep(cur);
  const end = endState(cur, pieces);
  return { id: uid(), text: "", pos: end.pos, ball: end.ball, arrows: [] };
}

/** Where everything is once a step's arrows are done: runs at their ends, facing the way
    they end; a passed ball with the player nearest where the pass ends. */
export function endState(step: Step, pieces: Piece[]): { pos: Record<string, Pos>; ball: Ball } {
  const pos = Object.fromEntries(Object.entries(step.pos).map(([k, v]) => [k, { ...v }]));
  for (const a of step.arrows) {
    if (a.kind === "pass" || !a.piece || !pos[a.piece]) continue;
    const path = arrowCurve(a, step, undefined);
    const e = path[path.length - 1];
    const dir = path.length > 1 ? Math.round(heading(path[Math.max(0, path.length - 3)], e)) : pos[a.piece].dir;
    pos[a.piece] = { x: e[0], y: e[1], dir };
  }
  let ball: Ball = { ...step.ball };
  const pass = step.arrows.find(a => a.kind === "pass");
  if (pass) {
    const e = pass.pts[pass.pts.length - 1];
    const rec = nearestPiece(pieces, pos, e, 3.2);
    ball = { holder: rec, x: e[0], y: e[1] };
  }
  return { pos, ball };
}

/** After an edit in step k: carry it through the later steps, so nobody teleports and the
    ball stays with whoever had it. Only what was carried before the edit is carried now
    (a player who stood still between two steps, a ball kept without a pass), matched by
    step id, so deliberate changes in old plays are left alone, and so is whatever the edit
    itself changed in a later step. Facing is never touched. */
export function settleFrom(before: Step[], after: Step[], k: number): Step[] {
  const was = new Map(before.map(s => [s.id, s]));
  let out = after;
  for (let j = Math.max(1, k + 1); j < out.length; j++) {
    const prev = out[j - 1], cur = out[j];
    const bPrev = was.get(prev.id), bCur = was.get(cur.id);
    if (!bPrev || !bCur) continue; // a new step is made from the one before it
    let pos = cur.pos;
    for (const [id, q] of Object.entries(cur.pos)) {
      const p = prev.pos[id], bp = bPrev.pos[id], bq = bCur.pos[id];
      if (!p || !bp || !bq) continue;
      if (prev.arrows.some(a => a.kind !== "pass" && a.piece === id)) continue; // his run takes him there
      if (bPrev.arrows.some(a => a.kind !== "pass" && a.piece === id)) continue;
      if (q.x !== bq.x || q.y !== bq.y) continue; // the edit placed him here itself (auto-place)
      const stood = bq.x === bp.x && bq.y === bp.y;
      if (stood && (q.x !== p.x || q.y !== p.y)) {
        if (pos === cur.pos) pos = { ...cur.pos };
        pos[id] = { ...q, x: p.x, y: p.y };
      }
    }
    let ball = cur.ball;
    const kept = !bPrev.arrows.some(a => a.kind === "pass") && bCur.ball.holder === bPrev.ball.holder
      && cur.ball.holder === bCur.ball.holder; // a holder the edit set itself stays
    if (kept && !prev.arrows.some(a => a.kind === "pass") && cur.ball.holder !== prev.ball.holder) ball = { ...cur.ball, holder: prev.ball.holder, ...(prev.ball.holder ? {} : { x: prev.ball.x, y: prev.ball.y }) };
    if (pos !== cur.pos || ball !== cur.ball) {
      if (out === after) out = after.slice();
      out[j] = { ...cur, pos, ball };
    }
  }
  return out;
}

/** Steps whose pass now goes to the player who passes it (after an earlier step changed who has the ball). */
export function selfPasses(steps: Step[]): number[] {
  const bad: number[] = [];
  steps.forEach((s, i) => {
    const nx = steps[i + 1];
    if (nx && s.ball.holder && s.arrows.some(a => a.kind === "pass") && nx.ball.holder === s.ball.holder) bad.push(i);
  });
  return bad;
}

/** The way a piece faces at the end of its run from step k-1, or null if it didn't skate. */
export function runEndDir(steps: Step[], k: number, id: string): number | null {
  const prev = steps[k - 1];
  const run = prev && moveArrow(prev, id);
  if (!run) return null;
  const path = arrowCurve(run, prev, steps[k]);
  if (path.length < 2 || polyLength(path) < 0.5) return null;
  return Math.round(heading(path[Math.max(0, path.length - 3)], path[path.length - 1]));
}

/** Move a piece in step k. With follow, later steps where it stood still follow along
    (used when a new run sets where he ends up); without it only step k changes, so editing
    an early step never rearranges the steps already planned after it. */
export function movePiece(steps: Step[], k: number, id: string, to: Partial<Pos>, follow = false): Step[] {
  const out = steps.slice();
  const old = out[k].pos[id];
  out[k] = { ...out[k], pos: { ...out[k].pos, [id]: { ...old, ...to } } };
  if (!follow) return out;
  for (let j = k + 1; j < out.length; j++) {
    const prevArrow = out[j - 1].arrows.some(a => a.piece === id);
    const cur = out[j].pos[id];
    if (prevArrow || !cur || cur.x !== old.x || cur.y !== old.y || cur.dir !== old.dir) break;
    out[j] = { ...out[j], pos: { ...out[j].pos, [id]: { ...cur, ...to } } };
  }
  return out;
}
