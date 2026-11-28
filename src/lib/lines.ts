/* Lines through a play: the main line, and variants that branch off it. */
import type { PlayData, Step, Variant } from "./types";
import { settleFrom } from "./play";

export type Line = string | null; // null = main line, else a variant id

const variantOf = (d: PlayData, line: Line): Variant | undefined =>
  line ? d.variants?.find(v => v.id === line) : undefined;

export function lineSteps(d: PlayData, line: Line): Step[] {
  const v = variantOf(d, line);
  return v ? [...d.steps.slice(0, v.from), ...v.steps] : d.steps;
}

/** Write a line's steps back: the shared part goes to the main line, the rest to the variant. */
export function writeLine(d: PlayData, line: Line, steps: Step[]): PlayData {
  const v = variantOf(d, line);
  if (!v) return { ...d, steps };
  const main = [...steps.slice(0, v.from), ...d.steps.slice(v.from)];
  return { ...d, steps: main, variants: d.variants!.map(x => (x.id === v.id ? { ...x, steps: steps.slice(v.from) } : x)) };
}

/** After an edit in step k of `edited`: settle the later steps of that line and of every
    line sharing step k (a variant that branches after it), so the change reaches them too. */
export function settleLines(before: PlayData, after: PlayData, edited: Line, k: number): PlayData {
  let d = after;
  const own = lineSteps(after, edited);
  const ref = own[k], refNext = own[k + 1], wasNext = lineSteps(before, edited)[k + 1];
  // who has the ball after the shared step k, if the edit changed it (a pass added or erased)
  const newBall = refNext && wasNext && refNext.id === wasNext.id && (refNext.ball.holder !== wasNext.ball.holder || refNext.ball.x !== wasNext.ball.x || refNext.ball.y !== wasNext.ball.y)
    ? refNext.ball : null;
  for (const l of [null, ...(after.variants ?? []).map(v => v.id)] as Line[]) {
    let s = lineSteps(d, l);
    if (l !== edited && (!ref || s[k] !== ref)) continue;
    if (l !== edited && newBall && s[k + 1] && s[k + 1] !== refNext) {
      // the line's own next step: the same pass reaches the same receiver
      s = s.slice();
      s[k + 1] = { ...s[k + 1], ball: { ...newBall } };
      d = writeLine(d, l, s);
    }
    const settled = settleFrom(lineSteps(before, l), s, k);
    if (settled !== s) d = writeLine(d, l, settled);
  }
  return d;
}

/** Apply to every step in every line (adding or removing a player). */
export function everyStep(d: PlayData, fn: (s: Step) => Step): PlayData {
  return { ...d, steps: d.steps.map(fn), variants: d.variants?.map(v => ({ ...v, steps: v.steps.map(fn) })) };
}

/** First step of a line that belongs only to it (0 for the main line). */
export function ownFrom(d: PlayData, line: Line) {
  return variantOf(d, line)?.from ?? 0;
}

/** A variant's own (stored) name, else `mainName` (the main line's label comes from the dictionary). */
export function lineName(d: PlayData, line: Line, mainName: string) {
  return variantOf(d, line)?.name ?? mainName;
}

/** The lines you can continue on from step k of `line` (more than one = a choice). */
export function choicesAt(d: PlayData, line: Line, k: number): Line[] {
  const v = variantOf(d, line);
  if (v && k >= v.from) return [line]; // already on a variant past its branch
  const branching = (d.variants ?? []).filter(x => x.from === k).map(x => x.id);
  if (!branching.length) return [line];
  return [...(d.steps.length > k + 1 ? [null] : []), ...branching];
}

/** Who receives the pass at step k on this line, if there is one. */
export function receiverAt(d: PlayData, line: Line, k: number): string | null {
  const s = lineSteps(d, line);
  if (!s[k]?.arrows.some(a => a.kind === "pass")) return null;
  return s[k + 1]?.ball.holder ?? null;
}
