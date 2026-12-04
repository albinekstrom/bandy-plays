/* Where a skater looks: his body faces where he skates (smoothed), his head turns to the ball
   the way a neck allows. Used by the 3D view for the eyes camera and every skater's head.
   Angles in radians; yaw is measured like a play's `dir` (towards +y on the rink is positive,
   i.e. to the skater's right), pitch up is positive. */

const DEG = Math.PI / 180;

export const GAZE = {
  /** The ball within this much of straight ahead is seen without turning the head. */
  field: 35 * DEG,
  /** How far the head turns from the body, either way. */
  limit: 80 * DEG,
  /** Pitch range of the head, and its rest (a little down, at the ice ahead). */
  down: -0.7, up: 0.45, rest: -0.12,
  /** Within the field the head leans this share of the way towards the ball. */
  bias: 0.25,
  /** Each boundary is crossed only this far past it, so the ball sitting on one never flickers. */
  hysteresis: 6 * DEG,
  /** Critical damping's smooth time: a change of gaze is ~90% done in 0.3 s. */
  smooth: 0.15,
  /** Seconds the body's heading lags the path's tangent (exponential: about 0.4 s of path). */
  heading: 0.18,
};

/** Angle a - b, wrapped to (-π, π]. */
export function angleDiff(a: number, b: number) {
  let d = (a - b) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

/** Critically damped approach of x (velocity v) to target in about `smooth` seconds;
    stable for any dt. Returns the new [x, v]. */
export function damp(x: number, v: number, target: number, smooth: number, dt: number): [number, number] {
  const w = 2 / smooth, e = w * dt;
  const k = 1 / (1 + e + 0.48 * e * e + 0.235 * e * e * e);
  const change = x - target, tmp = (v + w * change) * dt;
  return [target + (change + tmp) * k, (v - w * tmp) * k];
}

/** The body's heading: the path's direction smoothed over the last fraction of a second.
    `dt` 0 (a jump: another step, a new viewer) takes the direction as it is. */
export function smoothHeading(heading: number, dir: number, dt: number, tau = GAZE.heading) {
  if (dt <= 0 || !Number.isFinite(heading)) return dir;
  return heading + angleDiff(dir, heading) * (1 - Math.exp(-dt / tau));
}

/** ahead: the ball is in sight looking forward; turn: the head turns to it; behind: past the
    neck's reach, so he looks forward. */
export type GazeMode = "ahead" | "turn" | "behind";

export interface Gaze {
  mode: GazeMode;
  /** Head yaw relative to the body, and pitch; their rates. */
  yaw: number; pitch: number; vy: number; vp: number;
}
export const newGaze = (): Gaze => ({ mode: "ahead", yaw: 0, pitch: GAZE.rest, vy: 0, vp: 0 });

/** The mode for a ball `bearing` off the body's heading, with hysteresis at both boundaries. */
export function gazeMode(mode: GazeMode, bearing: number, field = GAZE.field): GazeMode {
  const a = Math.abs(bearing), h = GAZE.hysteresis;
  if (a > GAZE.limit + h) return "behind";
  if (a < field - h) return "ahead";
  if (mode === "behind") return a < GAZE.limit - h ? "turn" : "behind";
  if (mode === "ahead") return a > field + h ? "turn" : "ahead";
  return "turn";
}

/** Where the head aims in a mode: [yaw relative to the body, pitch]. */
export function gazeTarget(mode: GazeMode, bearing: number, ballPitch: number): [number, number] {
  const pitch = Math.min(GAZE.up, Math.max(GAZE.down, ballPitch));
  if (mode === "behind") return [0, GAZE.rest];
  if (mode === "ahead") return [bearing * GAZE.bias, GAZE.rest + (pitch - GAZE.rest) * GAZE.bias];
  return [Math.min(GAZE.limit, Math.max(-GAZE.limit, bearing)), pitch];
}

/** One frame: the ball at `bearing` from the body's heading and `ballPitch` from the eyes.
    `field` narrows the in-sight cone (a narrow screen shows less). Returns whether it moved. */
export function stepGaze(g: Gaze, bearing: number, ballPitch: number, dt: number, field = GAZE.field) {
  g.mode = gazeMode(g.mode, bearing, field);
  const [ty, tp] = gazeTarget(g.mode, bearing, ballPitch);
  const y0 = g.yaw, p0 = g.pitch;
  [g.yaw, g.vy] = damp(g.yaw, g.vy, ty, GAZE.smooth, dt);
  [g.pitch, g.vp] = damp(g.pitch, g.vp, tp, GAZE.smooth, dt);
  const still = Math.abs(g.yaw - ty) < 1e-3 && Math.abs(g.pitch - tp) < 1e-3 && Math.abs(g.vy) + Math.abs(g.vp) < 1e-3;
  if (still) { g.yaw = ty; g.pitch = tp; g.vy = g.vp = 0; }
  return g.yaw !== y0 || g.pitch !== p0;
}
