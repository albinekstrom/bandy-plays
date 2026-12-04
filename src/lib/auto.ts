/* "Placera övriga automatiskt": players who take no part in the drawn runs and passes
   shift from their starting spots and keep the team's shape. They glide only as far as
   the coach's own action gives them time for, so the step's timing never changes; the
   nearest defender closes on the ball, the keepers stay in goal. */
import type { Piece, Pos, Pt, Step } from "./types";
import { DEFAULT_SPORT, type Sport } from "./sports";
import { ballPoint, plan, TURN } from "./play";
import { clamp } from "./geom";

const GLIDE_SPEED = 2.4; // metres per second during the coach's action
const ENGAGE = 10, RELEASE = 14, STAND_OFF = 6; // metres

/** Move from `from` towards (x, y), at most `budget` metres, facing `look`. Only x, y and
    dir change on `at` (the player's place in this step), so its other fields are kept. */
function glide(from: Pos, at: Pos, x: number, y: number, budget: number, look: Pt): Pos {
  const dx = x - from.x, dy = y - from.y;
  const distance = Math.hypot(dx, dy);
  const fraction = distance > budget ? budget / distance : 1;
  x = from.x + dx * fraction;
  y = from.y + dy * fraction;
  return { ...at, x, y, dir: Math.round(Math.atan2(look[1] - y, look[0] - x) * 180 / Math.PI) };
}

/** Who takes part in the drawn play (holds the ball or has a run in any step): never placed automatically. */
export const involvedIn = (steps: Step[]) => new Set(steps.flatMap(s => [s.ball.holder, ...s.arrows.map(a => a.piece)]));

/** `only`: place just in the steps it says yes to (by index: "Placera egna övriga automatiskt"
    is set per step). In the other steps a player who stood still stays with wherever the step
    before now has him, so nobody jumps. */
export function autoPlace(steps: Step[], pieces: Piece[], opts: { us: boolean; them: boolean }, sport: Sport = DEFAULT_SPORT, only?: (index: number) => boolean): Step[] {
  if (steps.length < 2) return steps;
  const L = sport.length, W = sport.width, MIDY = W / 2;
  const first = steps[0];
  const origin = ballPoint(first.ball, first.pos);
  // Preserve the full paths of passers, receivers and drawn runs, including approach steps.
  const involved = involvedIn(steps);
  const sides = new Map(pieces.map(p => [p.id, p.side]));
  const automatic = pieces.filter(p => opts[p.side] && !involved.has(p.id) && first.pos[p.id]);
  if (!automatic.length) return steps;
  const autoIds = new Set(automatic.map(p => p.id));
  const keepers = new Set<string>();
  for (const side of ["us", "them"] as const) {
    let nearest = "", distance = 6;
    for (const p of pieces) {
      const q = first.pos[p.id];
      if (p.side !== side || !q) continue;
      const d = Math.hypot(q.x - (side === "us" ? 0 : L), q.y - MIDY);
      if (d < distance) { distance = d; nearest = p.id; }
    }
    if (nearest) keepers.add(nearest);
  }
  const out = [first];
  let presser: string | undefined;
  for (let index = 1; index < steps.length; index++) {
    const cur = steps[index];
    const prev = out[out.length - 1];
    if (only && !only(index)) {
      const was = steps[index - 1];
      let pos = cur.pos;
      for (const p of automatic) {
        const q = cur.pos[p.id], b = was.pos[p.id], now = prev.pos[p.id];
        if (!q || !b || !now || q.x !== b.x || q.y !== b.y || (now.x === q.x && now.y === q.y)) continue;
        if (pos === cur.pos) pos = { ...cur.pos };
        pos[p.id] = { ...q, x: now.x, y: now.y };
      }
      out.push(pos === cur.pos ? cur : { ...cur, pos });
      continue;
    }
    // Only coach-controlled skates set the clock, even when placement is applied twice.
    const fixed = Object.fromEntries(Object.entries(prev.pos).filter(([id]) => !autoIds.has(id)));
    const motion = plan({ ...prev, pos: fixed }, cur);
    const budget = GLIDE_SPEED * (motion.pass?.start ?? Math.max(0, motion.T - TURN));
    // move with the ball until it is played, but end the step facing where it lands
    const focus = motion.pass?.path[0] ?? ballPoint(cur.ball, cur.pos);
    const look = ballPoint(cur.ball, cur.pos);
    const carrierSide = prev.ball.holder ? sides.get(prev.ball.holder) : undefined;
    const pos = { ...cur.pos };
    let closest = ENGAGE;
    let choice: string | undefined;
    for (const p of automatic) {
      const q = prev.pos[p.id];
      if (!q || !pos[p.id] || !carrierSide || p.side === carrierSide || keepers.has(p.id)) continue;
      const d = Math.hypot(q.x - focus[0], q.y - focus[1]);
      if (p.id === presser && d <= RELEASE) { choice = p.id; break; }
      if (d <= closest) { choice = p.id; closest = d; }
    }
    presser = choice;
    for (const side of ["us", "them"] as const) {
      const group = automatic.filter(p => p.side === side && prev.pos[p.id] && pos[p.id]);
      const homes = group.filter(p => !keepers.has(p.id)).map(p => first.pos[p.id]);
      // Limit the translation for the whole formation at the boards.
      const shiftX = homes.length ? clamp((focus[0] - origin[0]) * 0.3, -Math.min(...homes.map(q => q.x)), L - Math.max(...homes.map(q => q.x))) : 0;
      const shiftY = homes.length ? clamp((focus[1] - origin[1]) * 0.18, -Math.min(...homes.map(q => q.y)), W - Math.max(...homes.map(q => q.y))) : 0;
      for (const p of group) {
        const home = first.pos[p.id];
        let x = home.x + shiftX, y = home.y + shiftY;
        if (keepers.has(p.id)) {
          x = home.x;
          y = home.y + clamp(shiftY, -1.6, 1.6);
        } else if (p.id === presser) {
          const dx = (side === "us" ? 0 : L) - focus[0], dy = MIDY - focus[1];
          const distance = Math.hypot(dx, dy) || 1;
          x = focus[0] + STAND_OFF * dx / distance;
          y = focus[1] + STAND_OFF * dy / distance;
        }
        pos[p.id] = glide(prev.pos[p.id], pos[p.id], clamp(x, 0, L), clamp(y, 0, W), budget, look);
      }
    }
    out.push({ ...cur, pos });
  }
  return out;
}
