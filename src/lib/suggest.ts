/* Pass suggestions: the two best passes for the ball carrier at this moment, by a score a
   coach can follow. Three parts, each scaled to 0–1 (progress −1–1):

     lane     how much time the pass has to spare before an opponent can cut it off
              (`laneStatus` from lanes.ts: ball at PASS_SPEED, opponents react, then skate),
              LANE_CAP seconds or more = 1. A closed lane is never suggested.
     space    when the ball arrives: how long the nearest opponent needs to reach the
              receiver (space.ts's reach time, turning included), SPACE_CAP s or more = 1.
     progress metres the pass brings the ball closer to the opponent goal, FORWARD_M = 1.
              Backwards counts harder: BACK_M metres back = −1.

   score = W_LANE·lane + W_SPACE·space + W_PROGRESS·progress − (risky lane ? RISKY_PENALTY : 0)

   The pass is aimed where the receiver will be when it arrives (his planned run), and the
   space is judged with everyone where they will be then. */
import type { Piece, Pos, Pt } from "./types";
import type { Sport } from "./sports";
import { clamp, dist } from "./geom";
import { laneStatus, PASS_SPEED } from "./lanes";
import { reachTime } from "./space";

export const W_LANE = 0.35;
export const W_SPACE = 0.35;
export const W_PROGRESS = 0.3;
export const RISKY_PENALTY = 0.15;
export const LANE_CAP = 1;      // s of margin that counts as fully open
export const SPACE_CAP = 2.5;   // s before pressure that counts as fully free
export const FORWARD_M = 25;    // m towards goal that counts as full progress
export const BACK_M = 12;       // m away from goal that counts as fully backwards

export type Reason = "space" | "open" | "forward" | "risky" | "back" | "best";

export interface Suggestion {
  id: string;
  /** Where the pass is aimed: the receiver when it arrives. */
  to: Pt;
  score: number;
  /** Seconds to spare on the lane, seconds before pressure on arrival, metres gained. */
  lane: number;
  space: number;
  gain: number;
  risky: boolean;
  reasons: Reason[];
}

export interface PassInput {
  pieces: Piece[];
  holder: string;
  /** Where the ball is now. */
  ball: Pt;
  /** Everyone now. */
  now: Record<string, Pos>;
  /** Everyone `secs` seconds from now (from the planned motion; may just return `now`). */
  at: (secs: number) => Record<string, Pos>;
  sport: Sport;
}

/** All passes that aren't cut off, best first. */
export function rankPasses({ pieces, holder, ball, now, at, sport }: PassInput): Suggestion[] {
  const side = pieces.find(p => p.id === holder)?.side;
  if (!side) return [];
  // we attack towards +x; the opponents the other way
  const goal: Pt = side === "us" ? [sport.length, sport.width / 2] : [0, sport.width / 2];
  const opps = pieces.filter(p => p.side !== side);
  const oppsNow = opps.map(p => now[p.id]).filter(Boolean);
  const out: Suggestion[] = [];
  for (const p of pieces) {
    if (p.side !== side || p.id === holder || !now[p.id]) continue;
    // aim where he'll be when the ball gets there (one refinement is plenty at pass speed)
    let later = at(dist(ball, [now[p.id].x, now[p.id].y]) / PASS_SPEED);
    let to: Pt = later[p.id] ? [later[p.id].x, later[p.id].y] : [now[p.id].x, now[p.id].y];
    const flight = dist(ball, to) / PASS_SPEED;
    later = at(flight);
    if (later[p.id]) to = [later[p.id].x, later[p.id].y];
    if (dist(ball, to) < 2) continue; // he's on the ball already: not a pass
    const lane = laneStatus(ball, to, oppsNow);
    if (lane.status === "closed") continue;
    let space = SPACE_CAP;
    for (const o of opps) if (later[o.id]) space = Math.min(space, reachTime(later[o.id], to[0], to[1]));
    const gain = dist(ball, goal) - dist(to, goal);
    const risky = lane.status === "risky";
    const laneT = clamp(lane.margin, 0, LANE_CAP) / LANE_CAP;
    const spaceT = clamp(space, 0, SPACE_CAP) / SPACE_CAP;
    const progT = gain >= 0 ? Math.min(1, gain / FORWARD_M) : Math.max(-1, gain / BACK_M);
    const score = W_LANE * laneT + W_SPACE * spaceT + W_PROGRESS * progT - (risky ? RISKY_PENALTY : 0);
    out.push({ id: p.id, to, score, lane: lane.margin, space, gain, risky, reasons: reasons(lane.margin, risky, space, gain) });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** The best `n` passes. */
export const suggestPasses = (input: PassInput, n = 2) => rankPasses(input).slice(0, n);

/** Why, in a few words: what speaks for it first, then what speaks against it. */
function reasons(lane: number, risky: boolean, space: number, gain: number): Reason[] {
  const r: Reason[] = [];
  if (space >= 1.5) r.push("space");
  if (!risky && lane >= 0.6) r.push("open");
  if (gain >= 8) r.push("forward");
  if (risky) r.push("risky");
  if (gain <= -5) r.push("back");
  return r.length ? r.slice(0, 3) : ["best"];
}
