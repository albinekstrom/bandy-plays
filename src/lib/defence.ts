/* "Motståndare automatiskt": the opponents defend the way a bandy team usually does, so the
   coach only draws his own play.

   Styrning. Their nearest forward follows the ball carrier on a curved run and stands on his
   inside shoulder (the rink's centre side), so the carrier is steered out towards the nearest
   side line. Out there the back or half on that side steps up and closes the lane along the
   boards: the stop. Both keep PRESS / STOP metres off (inside 2–5 m): nobody tackles, takes
   the ball or stands in a pass. The rest shift towards the ball's side as a compact block
   whose lines follow the ball up and down the rink, and the keeper follows the ball across
   the goal mouth.

   It is set per step ("Motståndare automatiskt", Step.autoThem): a step that has it gets
   its opponents placed from where they stand in the step before, so nobody teleports. It
   covers every opponent, the keeper included, except one the coach has drawn a run for in
   that move: he is left alone and the others keep clear of him. Step 1 is always the coach's
   (or the AI's) starting picture. They are moved without drawn runs: where they stand is in
   the step's `pos`, a curved way there in the `glide` of the step before. Turning a step's
   switch on removes the opponents' drawn runs into it; turning it off keeps everyone where
   he is and makes the automatic movement into ordinary runs the coach can reshape or erase
   (`setStepAuto`). In a step without it, an opponent who stood still follows wherever the
   step before now has him.

   "Placera egna övriga automatiskt" (Step.autoUs) is the same switch for our players who take
   no part in the play (src/lib/auto.ts); `withAuto` applies both to a whole play.

   Timing never changes: an opponent's way is at most as long as the coach's longest run in
   the step takes at skating speed (SKATE), so he is done before a pass leaves and before the
   step ends. In a step where none of ours skates, the opponents stand still, and they press
   the player who has the ball during the step: a pass is answered in the step after it.

   Pure and deterministic: the same play gives the same places, so recomputing an unchanged
   play changes nothing. */
import type { Arrow, Piece, PlayData, Pos, Pt, Step } from "./types";
import { DEFAULT_SPORT, sportOf, type Sport } from "./sports";
import { ballPoint, glidePath, plan, SKATE, uid } from "./play";
import { autoPlace, involvedIn } from "./auto";
import { clamp, dist, heading, polyLength } from "./geom";

/** How far off the carrier the pressing forward stands, and the one who closes the lane. */
export const PRESS = 3.5, STOP = 4;
/** Nobody ends a step nearer than this to another player; a little more to the carrier. */
export const MIN_GAP = 2, CARRIER_GAP = 2.5;
/** Only the presser and the lane closer go near the carrier: the block stays this far off him. */
const BLOCK_GAP = 5.5;
/** A forward further away than this doesn't press: the nearest player goal-side of the ball does. */
const FORWARD_REACH = 25;
/** The lane closer steps up when the carrier is this near; further off he holds his line in the lane. */
const STOP_REACH = 18;
/** Shares of the step's skating distance: the presser sprints, the block shifts at an easier pace. */
const PRESS_PACE = 0.9, STOP_PACE = 0.8, BLOCK_PACE = 0.6, KEEPER_PACE = 0.3;
/** Shorter moves than this aren't worth making: he stands still. */
const DEADBAND = 1;
const EDGE = 1.5; // metres kept to the boards and end lines

const r1 = (v: number) => Math.round(v * 10) / 10;
const isThem = (pieces: Piece[]) => { const ids = new Set(pieces.filter(p => p.side === "them").map(p => p.id)); return (id: string | null | undefined) => !!id && ids.has(id); };

interface Roles { keeper: string | null; forwards: Set<string>; outfield: string[] }

/** Who is who among the opponents, from where they start (or from their position codes when
    every one of them has one): the keeper in goal, the most advanced fifth as forwards. */
export function opponentRoles(pieces: Piece[], first: Step, sport: Sport = DEFAULT_SPORT): Roles {
  const L = sport.length, MIDY = sport.width / 2;
  const them = pieces.filter(p => p.side === "them" && first.pos[p.id]);
  const startX = new Map(sport.start.us.map(([code, x]) => [code, x]));
  const coded = them.length > 0 && them.every(p => startX.has(p.label)) && new Set(them.map(p => p.label)).size === them.length;
  let keeper: string | null = null;
  if (coded) keeper = them.find(p => p.label === sport.start.us[0]?.[0])?.id ?? null;
  else {
    let best = Math.max(6, L * 0.06);
    for (const p of them) {
      const q = first.pos[p.id], d = Math.hypot(q.x - L, q.y - MIDY);
      if (d < best) { best = d; keeper = p.id; }
    }
  }
  const out = them.filter(p => p.id !== keeper);
  // how far up the rink he plays: by code the sport's own shape, else how far from his goal he starts
  const advance = (p: Piece) => (coded ? startX.get(p.label)! : L - first.pos[p.id].x);
  const sorted = out.slice().sort((a, b) => advance(b) - advance(a));
  const n = out.length ? Math.max(1, Math.round(out.length / 5)) : 0;
  return { keeper, forwards: new Set(sorted.slice(0, n).map(p => p.id)), outfield: out.map(p => p.id) };
}

/** How long the coach's own movement in the step takes: the longest run of anyone but the
    automatic opponents (plan() lets a pass leave when it is done). */
function skateTime(prev: Step, cur: Step, auto: (id: string) => boolean): number {
  const pos = Object.fromEntries(Object.entries(prev.pos).filter(([id]) => !auto(id)));
  const motion = plan({ ...prev, pos }, cur);
  return Math.max(0, ...Object.values(motion.movers).map(m => m.dur));
}

const samePos = (a: Pos, b: Pos) => a.x === b.x && a.y === b.y && a.dir === b.dir;
const sameVia = (a: Record<string, Pt[]> | undefined, b: Record<string, Pt[]> | undefined) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

/** The steps with the opponents placed by the model in every step after `from` that has
    `autoThem`. Steps up to and including `from` are read as they stand (their places are
    where the model starts from). Opponents who have a drawn run into a step keep it: the
    model lets them be in that step. */
export function defend(steps: Step[], pieces: Piece[], sport: Sport = DEFAULT_SPORT, from = 0): Step[] {
  if (steps.length < 2) return steps;
  const L = sport.length, W = sport.width, MIDY = W / 2;
  const first = steps[0];
  const us = new Set(pieces.filter(p => p.side === "us").map(p => p.id));
  const roles = opponentRoles(pieces, first, sport);
  if (!roles.keeper && !roles.outfield.length) return steps;
  if (!steps.some((s, j) => j > from && s.autoThem === true)) return steps;
  const ball0 = ballPoint(first.ball, first.pos);
  const ids = [...(roles.keeper ? [roles.keeper] : []), ...roles.outfield];

  const out = steps.slice();
  let presser: string | null = null, stopper: string | null = null, side = 0;
  for (let j = Math.max(1, from + 1); j < out.length; j++) {
    const prev = out[j - 1], cur = out[j];
    const drawn = new Set(prev.arrows.filter(a => a.kind !== "pass" && a.piece).map(a => a.piece!));
    if (cur.autoThem !== true) {
      // not automatic: whoever stood still stays with where the step before now has him
      const was = steps[j - 1];
      let pos = cur.pos;
      for (const id of ids) {
        const q = cur.pos[id], b = was.pos[id], now = prev.pos[id];
        if (drawn.has(id) || !q || !b || !now || q.x !== b.x || q.y !== b.y || (now.x === q.x && now.y === q.y)) continue;
        if (pos === cur.pos) pos = { ...cur.pos };
        pos[id] = { ...q, x: now.x, y: now.y };
      }
      if (pos !== cur.pos) out[j] = { ...cur, pos };
      presser = null; stopper = null;
      continue;
    }
    const mine = ids.filter(id => prev.pos[id] && cur.pos[id] && !drawn.has(id));
    const look = ballPoint(cur.ball, cur.pos);
    const carrier = prev.ball.holder && us.has(prev.ball.holder) ? cur.pos[prev.ball.holder] ?? null : null;
    const reach = Math.max(0, SKATE * skateTime(prev, cur, id => mine.includes(id)) - 0.05);

    const target = new Map<string, Pt>();
    const pace = new Map<string, number>();
    const at = (id: string): Pt => [prev.pos[id].x, prev.pos[id].y];
    if (carrier && reach > 0) {
      const C: Pt = [carrier.x, carrier.y];
      // the side he is steered to: the nearer side line; in the middle the side he was on
      if (Math.abs(C[1] - MIDY) >= 3 || !side) side = C[1] < MIDY ? -1 : C[1] > MIDY ? 1 : side || -1;
      const inside = -side;

      /* the block: lines keep their share of the way between the ball and their goal, and the
         whole shape slides half the way to the ball's side, a little narrower */
      const block = (id: string): Pt => {
        const h = first.pos[id];
        const span = L - EDGE - 3 - ball0[0];
        const share = span > 1 ? (h.x - ball0[0]) / span : 1;
        const x = share >= 0 ? h.x + (C[0] + share * (L - EDGE - 3 - C[0]) - h.x) * 0.6 : h.x + (C[0] - ball0[0]) * 0.3;
        const y = MIDY + (C[1] - MIDY) * 0.5 + (h.y - MIDY) * 0.85;
        return [clamp(x, EDGE, L - 5), clamp(y, EDGE, W - EDGE)];
      };
      const field = mine.filter(id => id !== roles.keeper);

      // styrning: the nearest forward, kept while he is about as near as any other
      const near = (pool: string[]) => pool.reduce<{ id: string | null; d: number }>((b, id) => { const d = dist(at(id), C); return d < b.d ? { id, d } : b; }, { id: null, d: Infinity });
      const fw = near(field.filter(id => roles.forwards.has(id)));
      let press: string | null = null;
      if (presser && field.includes(presser) && roles.forwards.has(presser) && dist(at(presser), C) <= Math.min(FORWARD_REACH, fw.d + 8)) press = presser;
      else if (fw.id && fw.d <= FORWARD_REACH) press = fw.id;
      else {
        const goalSide = field.filter(id => prev.pos[id].x >= C[0] - 1);
        const cand = near(goalSide);
        press = presser && goalSide.includes(presser) && dist(at(presser), C) <= cand.d + 6 ? presser : cand.d <= FORWARD_REACH ? cand.id : null;
      }
      presser = press;

      // the stop: the back or half on the ball's side closes the lane along the boards
      const lane: Pt = [clamp(C[0] + STOP * 0.96, EDGE, L - EDGE), clamp(C[1] + side * STOP * 0.28, EDGE, W - EDGE)];
      const cost = (id: string) => dist(at(id), lane) + ((first.pos[id].y - MIDY) * side < 0 ? 12 : 0);
      const cands = field.filter(id => id !== press && !roles.forwards.has(id) && prev.pos[id].x >= C[0] - 2);
      let stop: string | null = null, best = Infinity;
      for (const id of cands) { const c = cost(id); if (c < best) { best = c; stop = id; } }
      if (stopper && cands.includes(stopper) && cost(stopper) <= best + 6) stop = stopper;
      stopper = stop;

      for (const id of field) {
        let t = block(id), share = BLOCK_PACE;
        if (id === press) {
          // on the carrier's inside shoulder: ahead of him when the presser is goal-side, else a step behind
          const ahead = prev.pos[id].x >= C[0] ? 0.5 : -0.5, n = Math.hypot(ahead, 1);
          t = [C[0] + (PRESS * ahead) / n, C[1] + (PRESS * inside) / n];
          share = PRESS_PACE;
        } else if (id === stop) {
          t = dist(at(id), C) <= STOP_REACH ? lane : [t[0], t[1] + (lane[1] - t[1]) * 0.7];
          share = STOP_PACE;
        }
        target.set(id, [clamp(t[0], EDGE, L - EDGE), clamp(t[1], EDGE, W - EDGE)]);
        pace.set(id, share);
      }
      if (roles.keeper && mine.includes(roles.keeper)) {
        const h = first.pos[roles.keeper], half = Math.max(0, sport.goal.width / 2 - 0.3);
        target.set(roles.keeper, [h.x, MIDY + clamp((C[1] - MIDY) * 0.15, -half, half)]);
        pace.set(roles.keeper, KEEPER_PACE);
      }
    } else if (!carrier) { presser = null; stopper = null; }

    /* where each one ends: towards his target as far as the step gives him time, then apart
       from everyone else, off the carrier and out of the pass */
    const end = new Map<string, Pt>();
    const max = new Map<string, number>();
    for (const id of mine) {
      const a = at(id), t = target.get(id) ?? a, m = reach * (pace.get(id) ?? 0), d = dist(a, t);
      max.set(id, m);
      end.set(id, d < DEADBAND || m <= 0 ? a : d > m ? [a[0] + ((t[0] - a[0]) * m) / d, a[1] + ((t[1] - a[1]) * m) / d] : t);
    }
    const others: { p: Pt; gap: number; wide: number }[] = [];
    for (const [id, q] of Object.entries(cur.pos)) {
      if (mine.includes(id)) continue;
      const gap = id === prev.ball.holder || id === cur.ball.holder ? CARRIER_GAP : MIN_GAP;
      others.push({ p: [q.x, q.y], gap, wide: id === prev.ball.holder && carrier ? BLOCK_GAP : gap });
    }
    const pass = prev.arrows.find(a => a.kind === "pass" && !a.lob) && cur.ball.holder ? { a: ballPoint(prev.ball, cur.pos), b: look } : null;
    const rank = (id: string) => (id === roles.keeper ? 0 : id === presser ? 1 : id === stopper ? 2 : 3);
    const gapTo = (id: string, o: { gap: number; wide: number }) => (rank(id) === 3 ? o.wide : o.gap);
    const order = mine.slice().sort((a, b) => rank(b) - rank(a)); // the block gives way first
    for (let round = 0; round < 8; round++) {
      let moved = false;
      for (const id of order) {
        if (id === roles.keeper) continue;
        const a = at(id), m = max.get(id)!;
        let p = end.get(id)!;
        const away = (o: Pt, gap: number) => {
          const d = dist(p, o);
          if (d >= gap) return;
          // straight away from him; on top of him, back towards the own goal
          const ux = d > 1e-3 ? (p[0] - o[0]) / d : 1, uy = d > 1e-3 ? (p[1] - o[1]) / d : 0;
          p = [o[0] + ux * (gap + 0.15), o[1] + uy * (gap + 0.15)];
          moved = true;
        };
        for (const o of others) away(o.p, gapTo(id, o));
        for (const o of order) if (o !== id && rank(o) <= rank(id)) away(end.get(o)!, MIN_GAP);
        if (pass) {
          const { a: s, b: e } = pass, len2 = (e[0] - s[0]) ** 2 + (e[1] - s[1]) ** 2;
          const u = len2 > 1e-6 ? clamp(((p[0] - s[0]) * (e[0] - s[0]) + (p[1] - s[1]) * (e[1] - s[1])) / len2, 0, 1) : 0;
          away([s[0] + (e[0] - s[0]) * u, s[1] + (e[1] - s[1]) * u], MIN_GAP);
        }
        p = [clamp(p[0], EDGE, L - EDGE), clamp(p[1], EDGE, W - EDGE)];
        const d = dist(a, p);
        // getting out of someone's way may use the whole step, never more
        const lim = Math.max(m, Math.min(reach - 0.1, MIN_GAP + 1), 0);
        if (d > lim) p = lim > 0 ? [a[0] + ((p[0] - a[0]) * lim) / d, a[1] + ((p[1] - a[1]) * lim) / d] : a;
        end.set(id, p);
      }
      if (!moved) break;
    }
    // whoever still can't keep his distance (no time to skate round) stops short on his way
    for (const id of order) {
      if (id === roles.keeper) continue;
      const a = at(id);
      const tight = (p: Pt) => others.some(o => dist(p, o.p) < Math.min(gapTo(id, o), Math.max(o.gap, dist(a, o.p))) - 0.01)
        || order.some(o => o !== id && dist(p, end.get(o)!) < MIN_GAP - 0.01);
      let p = end.get(id)!;
      for (let n = 0; n < 60 && tight(p) && dist(a, p) > 1e-6; n++) {
        const d = dist(a, p), back = Math.min(0.5, d);
        p = [p[0] + ((a[0] - p[0]) * back) / d, p[1] + ((a[1] - p[1]) * back) / d];
      }
      end.set(id, p);
    }

    /* the way there: the presser curves in from the inside, the others ease out of the
       direction they were skating; never longer than the step allows */
    const pos = { ...cur.pos };
    const glide: Record<string, Pt[]> = {};
    for (const id of mine) {
      const a = at(id), e0 = end.get(id)!;
      const e: Pt = [r1(e0[0]), r1(e0[1])];
      const len = dist(a, e);
      const limit = Math.max(reach, 0);
      let to = e;
      if (len > limit + 1e-9) to = a; // rounding pushed it over: he stays
      let via: Pt[] = [];
      if (to !== a && len > 4) {
        let bend: Pt | null = null;
        if (id === presser && carrier) {
          const inside = -side, b = Math.min(len * 0.22, 6);
          bend = [(a[0] + to[0]) / 2, (a[1] + to[1]) / 2 + inside * b];
        } else {
          const before = out[j - 2]?.pos[id];
          const h: Pt | null = before && dist([before.x, before.y], a) > 1 ? [(a[0] - before.x), (a[1] - before.y)] : null;
          if (h) {
            const hn = Math.hypot(h[0], h[1]), cx = (to[0] - a[0]) / len, cy = (to[1] - a[1]) / len;
            const dot = (h[0] * cx + h[1] * cy) / hn;
            const px = h[0] / hn - dot * cx, py = h[1] / hn - dot * cy; // what of his old direction goes across the new
            const b = Math.min(len * 0.25, 4);
            if (Math.hypot(px, py) > 0.35) bend = [a[0] + (to[0] - a[0]) * 0.4 + px * b, a[1] + (to[1] - a[1]) * 0.4 + py * b];
          }
        }
        for (let tries = 0; bend && tries < 4; tries++) {
          const v: Pt = [r1(clamp(bend[0], EDGE, L - EDGE)), r1(clamp(bend[1], EDGE, W - EDGE))];
          const path = glidePath(a, [v], to);
          const clear = others.every(o => path.every(q => dist(q, o.p) >= Math.min(o.gap, MIN_GAP) - 0.2));
          if (polyLength(path) <= limit && clear && polyLength(path) > len + 0.05) { via = [v]; break; }
          bend = [(bend[0] + (a[0] + to[0]) / 2) / 2, (bend[1] + (a[1] + to[1]) / 2) / 2]; // flatter
        }
      }
      const dir = Math.round(heading(to, look));
      const next: Pos = { ...cur.pos[id], x: to[0], y: to[1], dir: reach <= 0 || dist(to, look) < 0.5 ? cur.pos[id].dir : dir }; // nobody turns in a step where nothing is skated
      pos[id] = samePos(next, cur.pos[id]) ? cur.pos[id] : next;
      if (via.length) glide[id] = via;
    }
    // other players' glide entries (none today) are kept; the opponents' are the model's
    const keptGlide = Object.fromEntries(Object.entries(prev.glide ?? {}).filter(([id]) => !ids.includes(id)));
    const newGlide = { ...keptGlide, ...glide };
    if (!sameVia(prev.glide, newGlide)) {
      const { glide: _old, ...rest } = prev;
      void _old;
      out[j - 1] = Object.keys(newGlide).length ? { ...rest, glide: newGlide } : rest;
    }
    if (mine.some(id => pos[id] !== cur.pos[id])) out[j] = { ...cur, pos };
  }
  return out.every((s, i) => s === steps[i]) ? steps : out;
}

/** The opponents' automatic movement into step `k` as ordinary runs (what turning the step's
    switch off does): each one who moves there without a run gets a run along the same way,
    so everything plays exactly as before and can be reshaped by hand. */
export function glidesToRuns(steps: Step[], pieces: Piece[], k: number): Step[] {
  const them = isThem(pieces);
  const s = steps[k - 1], next = steps[k];
  if (!s || !next) return steps;
  const glide = Object.fromEntries(Object.entries(s.glide ?? {}).filter(([id]) => !them(id)));
  const add: Arrow[] = [];
  for (const [id, p] of Object.entries(s.pos)) {
    const q = next.pos[id];
    if (!them(id) || !q || dist([p.x, p.y], [q.x, q.y]) <= 0.05 || s.arrows.some(a => a.kind !== "pass" && a.piece === id)) continue;
    // his curve, unless plan() would ignore it too (see glidePath)
    const g = s.glide?.[id], straight = dist([p.x, p.y], [q.x, q.y]);
    const via = g?.length && polyLength(glidePath([p.x, p.y], g, [q.x, q.y])) > straight + 1e-6 ? g : [];
    add.push({ id: uid(), kind: "run", piece: id, pts: [[p.x, p.y], ...via, [q.x, q.y]] });
  }
  if (!add.length && sameVia(s.glide, glide)) return steps;
  const { glide: _old, ...rest } = s;
  void _old;
  const out = steps.slice();
  out[k - 1] = { ...rest, arrows: [...s.arrows, ...add], ...(Object.keys(glide).length ? { glide } : {}) };
  return out;
}

/** Both automatic placements for one line of steps, in the steps after `from` that ask for
    them: our other players first (the opponents answer where ours stand). Steps nothing
    changes in are returned as they were. */
export function autoSteps(steps: Step[], pieces: Piece[], sport: Sport = DEFAULT_SPORT, from = 0): Step[] {
  let s = steps;
  if (steps.some((x, j) => j > from && x.autoUs === true)) {
    const placed = autoPlace(steps, pieces, { us: true, them: false }, sport, j => j > from && steps[j].autoUs === true);
    // autoPlace builds new steps: keep the ones it didn't change
    const kept = placed.map((x, j) => (x === steps[j] || JSON.stringify(x.pos) === JSON.stringify(steps[j].pos) ? steps[j] : x));
    if (kept.some((x, j) => x !== steps[j])) s = kept;
  }
  return defend(s, pieces, sport, from);
}

/** Every line of the play (the main line and each variant) through `fn`; a variant is read
    with the main line's steps before it and only its own steps are written back. */
function everyLine(d: PlayData, fn: (steps: Step[]) => Step[]): PlayData {
  const main = fn(d.steps);
  let changed = main !== d.steps;
  const variants = d.variants?.map(v => {
    const own = fn([...main.slice(0, v.from), ...v.steps]).slice(v.from);
    if (own.length === v.steps.length && own.every((s, i) => s === v.steps[i])) return v;
    changed = true;
    return { ...v, steps: own };
  });
  return changed ? { ...d, steps: main, ...(variants ? { variants } : {}) } : d;
}

/** The play with the automatic steps of every line placed again (after any edit). A play
    with no automatic step comes back as it is. */
export function withAuto<T extends PlayData>(d: T): T {
  const sport = sportOf(d);
  return everyLine(d, s => autoSteps(s, d.pieces, sport)) as T;
}

/** Turn a step's "Motståndare automatiskt" (`them`) or "Placera egna övriga automatiskt"
    (`us`) on or off, in one line's steps. Step 1 has neither: it is the starting picture.
    On: the opponents' drawn runs into the step go (the model moves them) and the caller
    places the step (`withAuto`). Off: everyone stays where he is; the opponents' movement
    into the step becomes ordinary runs. */
export function setStepAuto(steps: Step[], pieces: Piece[], k: number, side: "us" | "them", on: boolean): Step[] {
  if (k < 1 || !steps[k]) return steps;
  const field = side === "them" ? "autoThem" : "autoUs";
  const out = steps.slice();
  const { [field]: _was, ...rest } = out[k];
  void _was;
  out[k] = on ? { ...rest, [field]: true } : rest;
  if (side !== "them") return out;
  if (!on) return glidesToRuns(out, pieces, k);
  const them = isThem(pieces), prev = out[k - 1];
  if (prev.arrows.some(a => a.kind !== "pass" && them(a.piece))) out[k - 1] = { ...prev, arrows: prev.arrows.filter(a => a.kind === "pass" || !them(a.piece)) };
  // without his run he stands still until the model moves him
  for (const [id, p] of Object.entries(prev.pos)) if (them(id) && out[k].pos[id]) out[k] = { ...out[k], pos: { ...out[k].pos, [id]: { ...out[k].pos[id], x: p.x, y: p.y } } };
  return out;
}

/** Is this player placed automatically in step `k` or a step before it (then dragging him
    there would only be undone: his start is moved in step 1)? */
export function autoPlacedBy(steps: Step[], pieces: Piece[], k: number, id: string): "us" | "them" | null {
  const side = pieces.find(p => p.id === id)?.side;
  const upTo = steps.slice(1, k + 1);
  if (side === "them") return upTo.some(s => s.autoThem === true) ? "them" : null;
  if (side === "us") return upTo.some(s => s.autoUs === true) && !involvedIn(steps).has(id) ? "us" : null;
  return null;
}
