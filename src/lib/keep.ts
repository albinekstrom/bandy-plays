/* "Om han behåller bollen": what happens if the player with the ball doesn't pass but keeps
   skating with it. His way is carried on from this moment (same speed, same turn, along his
   heading, inside the rink) and the opponents answer as in the defence model
   (src/lib/defence.ts): the nearest presses from the inside (styrning), the nearest one
   goal-side of him steps into his way. In the play they keep 2–5 m off; in this what-if they
   close as far as they get, which is the point: how near is the nearest opponent after
   1 and 2 seconds? View only: nothing here is stored. */
import type { Piece, Pos, Pt } from "./types";
import { DEFAULT_SPORT, type Sport } from "./sports";
import { SKATE } from "./play";
import { OPP_SPEED } from "./lanes";
import { clamp } from "./geom";

/** The moments shown, in seconds from now. */
export const KEEP_AHEAD = [1, 2] as const;
/** Free above FREE metres to the nearest opponent, closed below CLOSED, pressed between. */
export const FREE = 5, CLOSED = 2;
export type Pressure = "free" | "pressed" | "closed";
export const pressure = (metres: number): Pressure => (metres > FREE ? "free" : metres >= CLOSED ? "pressed" : "closed");

const REACT = 0.3;   // seconds before an opponent answers
const CONTACT = 0.8; // nobody skates through him: this close is on him
const MAX_TURN = 60; // degrees per second he can keep turning with the ball
const EDGE = 1;      // metres kept to the boards
const DT = 0.05;

export interface KeepPoint {
  ahead: number;
  /** Where he is then. */
  at: Pt;
  /** Metres to the nearest opponent then, and who that is. */
  nearest: number;
  by: string | null;
  state: Pressure;
  /** Where the opponents who chase him are then. */
  chasers: { id: string; at: Pt }[];
}
export interface Keep {
  holder: string;
  /** His way from now to the last moment. */
  path: Pt[];
  points: KeepPoint[];
}

const angle = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

/** The what-if for `holder` from the positions `now`. `before` is where everyone was `dt`
    seconds earlier (during playback): it gives his heading and how he is turning. Standing
    still, or without it, he sets off along `heading` (degrees: the way his drawn run starts),
    else the way he faces. null when nobody has the ball. */
export function keepBall(pieces: Piece[], now: Record<string, Pos>, holder: string | null, sport: Sport = DEFAULT_SPORT, before?: Record<string, Pos> | null, dt = 0.2, heading?: number | null): Keep | null {
  const me = holder ? now[holder] : undefined;
  const side = pieces.find(p => p.id === holder)?.side;
  if (!holder || !me || !side) return null;
  const L = sport.length, W = sport.width, MIDY = W / 2;
  const was = before?.[holder];
  const moving = !!was && dt > 0 && Math.hypot(me.x - was.x, me.y - was.y) > 0.15;
  let h = moving ? (Math.atan2(me.y - was!.y, me.x - was!.x) * 180) / Math.PI : heading ?? me.dir;
  const turn = moving ? clamp(angle(was!.dir, me.dir) / dt, -MAX_TURN, MAX_TURN) : 0;

  // the other side: who chases. The keeper stays in goal (but counts as the nearest opponent).
  const goalX = side === "us" ? L : 0;
  const opp = pieces.filter(p => p.side !== side && now[p.id]).map(p => ({ id: p.id, x: now[p.id].x, y: now[p.id].y }));
  const keeper = opp.reduce<{ id: string | null; d: number }>((b, o) => { const d = Math.hypot(o.x - goalX, o.y - MIDY); return d < b.d ? { id: o.id, d } : b; }, { id: null, d: Math.max(6, L * 0.06) }).id;
  const field = opp.filter(o => o.id !== keeper);
  const to = (o: { x: number; y: number }) => Math.hypot(o.x - me.x, o.y - me.y);
  const presser = field.slice().sort((a, b) => to(a) - to(b))[0];
  const ahead = (o: { x: number }) => (side === "us" ? o.x > me.x : o.x < me.x);
  const stopper = field.filter(o => o !== presser && ahead(o)).sort((a, b) => to(a) - to(b))[0];
  const inside = me.y < MIDY ? 1 : -1; // towards the middle of the rink

  let x = me.x, y = me.y;
  const path: Pt[] = [[x, y]];
  const points: KeepPoint[] = [];
  const last = KEEP_AHEAD[KEEP_AHEAD.length - 1];
  const steps = Math.round(last / DT);
  for (let i = 1; i <= steps; i++) {
    const t = i * DT;
    h += turn * DT;
    const r = (h * Math.PI) / 180;
    x = clamp(x + Math.cos(r) * SKATE * DT, EDGE, L - EDGE); // along the boards when he reaches them
    y = clamp(y + Math.sin(r) * SKATE * DT, EDGE, W - EDGE);
    if (t > REACT) {
      const chase = (o: { x: number; y: number } | undefined, tx: number, ty: number) => {
        if (!o) return;
        const d = Math.hypot(tx - o.x, ty - o.y), gap = Math.hypot(x - o.x, y - o.y);
        if (d < 1e-6 || gap <= CONTACT) return;
        const step = Math.min(OPP_SPEED * DT, d, Math.max(0, gap - CONTACT));
        o.x += ((tx - o.x) / d) * step;
        o.y += ((ty - o.y) / d) * step;
      };
      // the presser comes at his inside shoulder, the stopper into the way he is heading
      chase(presser, x, y + inside * Math.min(1, Math.max(0, Math.hypot(x - (presser?.x ?? x), y - (presser?.y ?? y)) - 1)));
      chase(stopper, clamp(x + Math.cos(r) * 1.5, EDGE, L - EDGE), clamp(y + Math.sin(r) * 1.5, EDGE, W - EDGE));
    }
    if (i % 4 === 0) path.push([x, y]);
    const mark = KEEP_AHEAD.find(a => Math.abs(a - t) < DT / 2);
    if (mark) {
      let nearest = Infinity, by: string | null = null;
      for (const o of opp) { const d = Math.hypot(o.x - x, o.y - y); if (d < nearest) { nearest = d; by = o.id; } }
      const metres = Number.isFinite(nearest) ? Math.round(nearest * 10) / 10 : Infinity;
      points.push({
        ahead: mark, at: [x, y], nearest: metres, by, state: pressure(metres),
        chasers: [presser, stopper].filter((o): o is NonNullable<typeof o> => !!o).map(o => ({ id: o.id, at: [o.x, o.y] as Pt })),
      });
    }
  }
  return { holder, path, points };
}
