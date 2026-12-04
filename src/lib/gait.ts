/* How a skater's legs move, from his speed and the curvature of his path: a ready stance when
   slow, straight strides on straights, crossovers ("överstegsåkning") in turns. Pure: the 3D
   view measures the motion, skater.ts poses the body from footAt().
   Skater frame (as skater.ts): x forward, y up, z to his right, metres. Curvature and lean are
   positive turning right (towards +z), like a play's `dir` growing. */
import { angleDiff } from "./gaze";

export const GAIT = {
  /** m/s: below `still` he stands ready; he starts striding again above `go`. */
  still: 0.8, go: 1.4,
  /** 1/m: crossovers past `crossIn` (a radius of ~14 m), back to strides under `crossOut`. */
  crossIn: 1 / 14, crossOut: 1 / 22,
  /** m/s: crossovers need some speed; they stop under this less the hysteresis. */
  crossSpeed: 2.2,
  /** Seconds a change of gait blends over. */
  blend: 0.2,
  /** Seconds speed and curvature are smoothed over (one frame's measure is noisy). */
  smoothV: 0.15, smoothK: 0.25,
  /** The most he leans into a turn (radians). */
  leanMax: 0.45,
};

export type GaitMode = "ready" | "stride" | "crossL" | "crossR";
const MODES: GaitMode[] = ["ready", "stride", "crossL", "crossR"];

export interface Gait {
  mode: GaitMode;
  /** Smoothed speed (m/s) and curvature (1/m). */
  v: number; k: number;
  /** Lean into the turn (radians), smoothed. */
  lean: number;
  /** How much of each gait is in the pose; they sum to 1. */
  w: Record<GaitMode, number>;
}
export const newGait = (): Gait => ({ mode: "ready", v: 0, k: 0, lean: 0, w: { ready: 1, stride: 0, crossL: 0, crossR: 0 } });

/** The gait for a speed and curvature, with hysteresis on every boundary. */
export function gaitMode(mode: GaitMode, v: number, k: number): GaitMode {
  if (v < GAIT.still || (mode === "ready" && v < GAIT.go)) return "ready";
  const crossing = mode === "crossL" || mode === "crossR";
  const fast = v > GAIT.crossSpeed - (crossing ? 0.4 : 0);
  const side: GaitMode = k > 0 ? "crossR" : "crossL";
  if (fast && Math.abs(k) > GAIT.crossIn) return side;
  // keep crossing while the turn lasts; a turn the other way must first ease below crossOut
  if (crossing && fast && Math.abs(k) > GAIT.crossOut && side === mode) return mode;
  return "stride";
}

/** The lean a skater needs to hold a turn: tan(lean) = v²·k / g. */
export const turnLean = (v: number, k: number) =>
  Math.max(-GAIT.leanMax, Math.min(GAIT.leanMax, Math.atan((v * v * k) / 9.81)));

const ema = (x: number, to: number, dt: number, tau: number) => x + (to - x) * (1 - Math.exp(-dt / tau));

/** One frame: the measured speed (m/s) and curvature (1/m) over `dt` seconds. Returns whether
    the gait still changes (blending, or the smoothing settling). */
export function stepGait(g: Gait, speed: number, curvature: number, dt: number) {
  g.v = ema(g.v, speed, dt, GAIT.smoothV);
  g.k = ema(g.k, Number.isFinite(curvature) ? curvature : 0, dt, GAIT.smoothK);
  g.mode = gaitMode(g.mode, g.v, g.k);
  const lean0 = g.lean;
  g.lean = ema(g.lean, g.mode === "ready" ? 0 : turnLean(g.v, g.k), dt, 0.2);
  let sum = 0, moving = Math.abs(g.lean - lean0) > 1e-4 || Math.abs(g.v - speed) > 0.05;
  for (const m of MODES) {
    const to = m === g.mode ? 1 : 0, w = g.w[m];
    g.w[m] = to > w ? Math.min(to, w + dt / GAIT.blend) : Math.max(to, w - dt / GAIT.blend);
    if (g.w[m] !== to) moving = true;
    sum += g.w[m];
  }
  for (const m of MODES) g.w[m] /= sum;
  return moving;
}

/** Speed and curvature from two positions `dt` apart; `heading` is the last direction of
    motion (radians), updated in place in `out`. */
export function measure(x0: number, y0: number, x1: number, y1: number, dt: number, out: { heading: number; v: number; k: number }) {
  const ds = Math.hypot(x1 - x0, y1 - y0);
  out.v = dt > 0 ? ds / dt : 0;
  out.k = 0;
  if (ds < 1e-3) return out;
  const h = Math.atan2(y1 - y0, x1 - x0);
  if (Number.isFinite(out.heading)) out.k = angleDiff(h, out.heading) / ds;
  out.heading = h;
  return out;
}

export interface Foot {
  /** Skate under the ankle: forward, height of the blade above the ice, sideways. */
  x: number; lift: number; z: number;
  /** Turned about y (radians, toe to the left positive, as three.js). */
  yaw: number;
}

const smooth = (u: number) => u * u * (3 - 2 * u);

/** One foot (side -1 left, +1 right) in one gait at stride phase `ph` (radians). The legs are
    half a stride apart: one pushes on the ice while the other comes back. */
export function gaitFoot(mode: GaitMode, side: -1 | 1, ph: number, out: Foot): Foot {
  const lp = ph + (side > 0 ? Math.PI : 0);
  if (mode === "ready") return Object.assign(out, { x: 0.04, lift: 0, z: side * 0.2, yaw: -side * 0.12 });
  if (mode === "stride") {
    // push out to the side and back; then come back in, gliding before and after the lift
    const push = Math.max(0, Math.sin(lp)), back = Math.max(0, -Math.sin(lp));
    return Object.assign(out, { x: 0.1 - 0.32 * push + 0.05 * back, lift: 0.09 * Math.max(0, back - 0.3) / 0.7, z: side * (0.16 + 0.28 * push), yaw: -side * 0.35 * push });
  }
  // crossovers: "in" is towards the turn's centre (l), c the turn (+1 right)
  const c = mode === "crossR" ? 1 : -1, inside = side === c;
  const g = (((lp / (2 * Math.PI)) % 1) + 1) % 1, onIce = g < 0.5, e = smooth(onIce ? g * 2 : g * 2 - 1);
  let x: number, l: number, lift = 0;
  if (inside) {
    if (onIce) { l = 0.18 - 0.28 * e; x = 0.05 - 0.27 * e; } // pushes out under the body
    else { l = -0.1 + 0.28 * e; x = -0.22 + 0.27 * e * e - 0.1 * Math.sin(Math.PI * e); lift = 0.08 * Math.sin(Math.PI * e); } // back round behind
  } else {
    if (onIce) { l = 0.1 - 0.3 * e; x = 0.1 - 0.15 * e; } // lands crossed, pushes out
    else { l = -0.2 + 0.3 * e; x = -0.05 + 0.15 * e + 0.24 * Math.sin(Math.PI * e); lift = 0.09 * Math.sin(Math.PI * e); } // steps over in front
  }
  return Object.assign(out, { x, lift, z: c * l, yaw: -c * 0.15 });
}

const _f: Foot = { x: 0, lift: 0, z: 0, yaw: 0 };
/** One foot in the blended gait: the gaits mixed by weight, all shifted out of the lean. */
export function footAt(g: Gait, side: -1 | 1, ph: number, out: Foot): Foot {
  out.x = out.lift = out.z = out.yaw = 0;
  for (const m of MODES) {
    const w = g.w[m];
    if (!w) continue;
    gaitFoot(m, side, ph, _f);
    out.x += w * _f.x; out.lift += w * _f.lift; out.z += w * _f.z; out.yaw += w * _f.yaw;
  }
  out.z -= 0.3 * Math.sin(g.lean); // the body leans in, so the skates are out from under it
  return out;
}

/** Hips above the ice and the sideways roll (radians, positive towards +z) for the gait. */
export function gaitBody(g: Gait, ph: number): { hipY: number; roll: number } {
  const w = g.w;
  const hipY = w.ready * 0.78 + w.stride * (0.8 + 0.02 * Math.sin(ph * 2)) + (w.crossL + w.crossR) * (0.76 + 0.015 * Math.sin(ph * 2));
  const roll = w.stride * 0.06 * Math.sin(ph) + (w.crossL + w.crossR) * 0.02 * Math.sin(ph) + g.lean;
  return { hipY, roll };
}
