/* Looking ahead: where everyone will be a few seconds after a moment in the play.
   The look-ahead follows the planned motion (`plan` / `frameAt`) through the following
   steps of the line, exactly as playback would show it, so a player keeps skating along
   his drawn runs. A player with no further run stands where his last run took him
   (that is what the play itself shows; guessing a glide would invent moves the coach
   didn't draw). Past the end of the play everyone stands. The short pause playback makes
   on each step during "Spela allt" is left out: it is a viewing aid, not game time. */
import type { Piece, Step } from "./types";
import { endState, frameAt, plan, stillFrame, type Frame, type Plan } from "./play";

/** The offsets (seconds) the coach can pick for the space map. */
export const AHEAD = [0, 1, 2, 3] as const;

/** Motion plans for a line: `plans[i]` is the move from step i to step i+1. A last step that
    still has arrows (drawn, but no "+ Steg" yet) gets a move to where its arrows end. */
export function timeline(steps: Step[], pieces: Piece[]): Plan[] {
  const out: Plan[] = [];
  for (let i = 0; i < steps.length - 1; i++) out.push(plan(steps[i], steps[i + 1]));
  const last = steps[steps.length - 1];
  if (last?.arrows.length) {
    const end = endState(last, pieces);
    out.push(plan(last, { id: last.id + ":end", text: "", pos: end.pos, ball: end.ball, arrows: [] }));
  }
  return out;
}

/** Which move and how far into it, `t` seconds into move k; null past the last move. */
export function seek(plans: Plan[], k: number, t: number): { i: number; s: number } | null {
  let i = k, s = Math.max(0, t);
  while (i < plans.length && s > plans[i].T) { s -= plans[i].T; i++; }
  return i < plans.length ? { i, s } : null;
}

/** Everything `ahead` seconds after `t` seconds into the move from step k. */
export function frameAhead(plans: Plan[], steps: Step[], k: number, t: number, ahead: number): Frame {
  const at = seek(plans, k, t + ahead);
  if (at) return frameAt(plans[at.i], at.s);
  const lastMove = plans.length - 1;
  if (lastMove >= k && lastMove >= 0) return frameAt(plans[lastMove], plans[lastMove].T); // the play is over: they stand
  return stillFrame(steps[Math.min(k, steps.length - 1)]);
}

/** Who has the ball `s` seconds into a move: nobody while a pass is in flight, or while a
    loose ball rolls to a new holder. */
export function holderAt(pl: Plan, s: number): string | null {
  const { a, b, pass } = pl;
  if (!pass) return a.ball.holder && a.ball.holder === b.ball.holder ? a.ball.holder : s <= 0 ? a.ball.holder : null;
  if (s < pass.start) return a.ball.holder;
  if (s < pass.start + pass.flight) return null;
  return b.ball.holder;
}

/** Who has the ball `ahead` seconds after `t` seconds into the move from step k. */
export function holderAhead(plans: Plan[], steps: Step[], k: number, t: number, ahead = 0): string | null {
  const at = seek(plans, k, t + ahead);
  if (at) return holderAt(plans[at.i], at.s);
  const lastMove = plans.length - 1;
  if (lastMove >= k && lastMove >= 0) return plans[lastMove].b.ball.holder;
  return steps[Math.min(k, steps.length - 1)]?.ball.holder ?? null;
}
