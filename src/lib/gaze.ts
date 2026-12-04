/* Where a skater looks: his body faces where he skates (smoothed), his head turns to the ball
   the way a neck allows. Used by the 3D view for the eyes camera and every skater's head.
   Angles in radians; yaw is measured like a play's `dir` (towards +y on the rink is positive,
   i.e. to the skater's right), pitch up is positive.
   In a pass everyone reads the ball's path a moment ahead (aimAt); the passer looks at his
   receiver just before he plays it. The eyes camera (an `Eyes` lens) also turns as far as the
   neck goes when the ball is behind, and pitches so the ball sits low in the picture; when the
   ball is still out of the picture, ballCue says where to point. */
import type { Frame, Plan } from "./play";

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

/** How high a lob flies at the top of its arc (metres): the 3D view draws it so. */
export const LOB_TOP = 3;

/** Where the eyes camera keeps the ball, and how far it may pitch to. */
export const FRAME = {
  /** A ball on the ice is brought up to this share of the screen's height from its bottom
      (inside the 12–25% band), and at least `clear` above the footer; never past the middle. */
  low: 0.15, clear: 0.05,
  /** A lofted ball is kept at least this share below the top. */
  high: 0.15,
  /** The eyes' pitch range: eyes move as well as the neck, so wider than the head's. */
  down: -1.0, up: 0.6,
  /** The in-sight cone is this share of the picture's half-width. */
  margin: 0.8,
};

/** The eyes camera: tan of half its vertical field, width / height, the part of the picture
    the header and footer leave (NDC y: -1 bottom, 1 top), and the ball when the head aims
    somewhere else (a passer at his receiver). Bearings are from the body's heading. */
export interface Eyes {
  tanV: number; aspect: number; floor?: number; ceil?: number;
  ball?: { bearing: number; pitch: number };
}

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
    neck's reach, so he looks forward (the eyes camera: turned as far as it goes, that side). */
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

/** Where a point `beta` off the camera's yaw and `elev` above the eye's level lands on the
    screen of a camera pitched `pitch`: NDC x (right +), y (up +), and whether it is in front. */
export function project(beta: number, elev: number, pitch: number, tanV: number, aspect: number) {
  const A = Math.cos(elev) * Math.cos(beta), B = Math.sin(elev);
  const z = A * Math.cos(pitch) + B * Math.sin(pitch), y = B * Math.cos(pitch) - A * Math.sin(pitch);
  const x = Math.cos(elev) * Math.sin(beta);
  return { x: x / (Math.abs(z) * tanV * aspect), y: y / (Math.abs(z) * tanV), front: z > 1e-6 };
}

/** The pitch that puts that point at screen height y (NDC). */
export function pitchFor(beta: number, elev: number, y: number, tanV: number) {
  const A = Math.cos(elev) * Math.cos(beta), B = Math.sin(elev), k = y * tanV;
  return Math.atan2(B - k * A, A + k * B);
}

/** The eyes camera's pitch for the ball `beta` off its yaw: as at rest, and only as far down
    as it takes to bring the ball up into the low band (or as far up as a lofted ball needs).
    A ball beside the picture counts as at its edge, so the pitch never runs off. */
export function framePitch(eyes: Eyes, beta: number, elev: number, rest = GAZE.rest) {
  const half = Math.atan(eyes.tanV * eyes.aspect);
  const b = Math.max(-half, Math.min(half, angleDiff(beta, 0)));
  const floor = eyes.floor ?? -1, ceil = eyes.ceil ?? 1;
  const low = pitchFor(b, elev, Math.min(-0.1, Math.max(-1 + 2 * FRAME.low, floor + 2 * FRAME.clear)), eyes.tanV);
  const high = pitchFor(b, elev, Math.max(0.1, ceil - 2 * FRAME.high), eyes.tanV);
  return Math.max(FRAME.down, Math.min(FRAME.up, Math.max(high, Math.min(rest, low))));
}

/** The in-sight cone of the eyes camera: what the screen shows either side, less a margin. */
export const eyesField = (e: Eyes) => Math.min(GAZE.field, Math.atan(e.tanV * e.aspect) * FRAME.margin);

/** Where the head aims in a mode: [yaw relative to the body, pitch]. With `eyes` (the eyes
    camera) the head turns to the neck's limit for a ball behind, on `side` (1 right, -1 left),
    and the pitch frames the ball. */
export function gazeTarget(mode: GazeMode, bearing: number, ballPitch: number, eyes?: Eyes, side = 1): [number, number] {
  const pitch = Math.min(GAZE.up, Math.max(GAZE.down, ballPitch));
  const yaw = mode === "behind" ? (eyes ? side * GAZE.limit : 0)
    : mode === "ahead" ? bearing * GAZE.bias
    : Math.min(GAZE.limit, Math.max(-GAZE.limit, bearing));
  if (eyes) {
    const ball = eyes.ball ?? { bearing, pitch: ballPitch };
    return [yaw, framePitch(eyes, ball.bearing - yaw, ball.pitch)];
  }
  if (mode === "behind") return [0, GAZE.rest];
  if (mode === "ahead") return [yaw, GAZE.rest + (pitch - GAZE.rest) * GAZE.bias];
  return [yaw, pitch];
}

/** One frame: the head aims at a point `bearing` from the body's heading and `ballPitch` from
    the eyes. `eyes` makes it the eyes camera (its field, the turn when behind, the framing).
    Returns whether it moved. */
export function stepGaze(g: Gaze, bearing: number, ballPitch: number, dt: number, eyes?: Eyes) {
  g.mode = gazeMode(g.mode, bearing, eyes ? eyesField(eyes) : GAZE.field);
  // behind: the side the ball is on, but straight behind he keeps the side his head is on
  const side = Math.abs(bearing) > Math.PI - GAZE.hysteresis && g.yaw !== 0 ? Math.sign(g.yaw) : Math.sign(bearing) || 1;
  const [ty, tp] = gazeTarget(g.mode, bearing, ballPitch, eyes, side);
  const y0 = g.yaw, p0 = g.pitch;
  [g.yaw, g.vy] = damp(g.yaw, g.vy, ty, GAZE.smooth, dt);
  [g.pitch, g.vp] = damp(g.pitch, g.vp, tp, GAZE.smooth, dt);
  const still = Math.abs(g.yaw - ty) < 1e-3 && Math.abs(g.pitch - tp) < 1e-3 && Math.abs(g.vy) + Math.abs(g.vp) < 1e-3;
  if (still) { g.yaw = ty; g.pitch = tp; g.vy = g.vp = 0; }
  return g.yaw !== y0 || g.pitch !== p0;
}

/* ---------- the ball out of the picture: a marker at the bottom edge ---------- */

export type CueDir = "left" | "right" | "behind" | "above" | "below";
export interface Cue {
  /** Where along the bottom edge, -1 (left) to 1 (right). */
  x: number;
  dir: CueDir;
}

/** The marker for the ball `beta` off the camera's yaw (right +) and `elev` above the eye's
    level, the camera pitched `pitch`; null while the ball is in the picture (between `floor`
    and the top). `prev` is the last answer: the ball sitting on an edge does not flicker. */
export function ballCue(prev: Cue | null, beta: number, elev: number, pitch: number, eyes: Eyes, pad = 0.04): Cue | null {
  const b = angleDiff(beta, 0);
  const p = project(b, elev, pitch, eyes.tanV, eyes.aspect), floor = eyes.floor ?? -1;
  const inside = (m: number) => p.front && Math.abs(p.x) <= 1 - m && p.y >= floor + m && p.y <= 1 - m;
  if (prev ? inside(pad) : inside(-pad)) return null;
  let dir: CueDir;
  if (p.front && Math.abs(p.x) <= 1) dir = p.y < floor ? "below" : "above";
  else if (Math.abs(b) > (prev?.dir === "behind" ? 125 : 135) * DEG) dir = "behind";
  else dir = b > 0 ? "right" : "left";
  const x = p.front ? Math.max(-1, Math.min(1, p.x)) : Math.sin(b) >= 0 ? Math.max(Math.sin(b), 0) : Math.min(Math.sin(b), 0);
  return { x, dir };
}

/* ---------- passes: read the ball's path, the passer his receiver ---------- */

export const AIM = {
  /** In flight, heads aim this many seconds ahead of the ball along its path. */
  lead: 0.25,
  /** The passer looks at his receiver from this long before he plays the ball. */
  preview: 0.5,
  /** Where on the receiver the passer looks (metres up): his club and hands. */
  receiver: 0.6,
};

/** A point heads aim at: on the rink, `z` metres up. */
export interface AimPoint { x: number; y: number; z: number }
/** Where heads aim t seconds into a plan, given its frame: `at` for everybody, but `passer`
    (if any) looks at `look`. Cheap: a few lerps. */
export interface Aim { at: AimPoint; passer: string | null; look: AimPoint | null }

export function aimAt(pl: Plan, t: number, f: Frame): Aim {
  const ball: AimPoint = { x: f.ball[0], y: f.ball[1], z: (f.lift ?? 0) * LOB_TOP };
  const pass = pl.pass;
  if (!pass) return { at: ball, passer: null, look: null };
  const passer = pl.a.ball.holder, rec = pl.b.ball.holder;
  if (t < pass.start) {
    if (!passer || t < pass.start - AIM.preview) return { at: ball, passer: null, look: null };
    const r = rec && rec !== passer ? f.pos[rec] : undefined;
    const [x, y] = r ? [r.x, r.y] : pass.path[1];
    return { at: ball, passer, look: { x, y, z: AIM.receiver } };
  }
  if (t >= pass.start + pass.flight) return { at: ball, passer: null, look: null };
  // in flight: a moment ahead along the path, never past where it ends
  const u = Math.min(1, (t - pass.start + AIM.lead) / pass.flight);
  const [from, to] = pass.path;
  const lift = pass.lob ? Math.sin(Math.PI * u) : 0;
  return { at: { x: from[0] + (to[0] - from[0]) * u, y: from[1] + (to[1] - from[1]) * u, z: lift * LOB_TOP }, passer: null, look: null };
}
