/* "Din uppgift": what a player does in a step, written by the coach (kept as typed) or,
   when empty, read off the arrows (in the language of `t`). */
import type { Piece, Step } from "./types";
import { DEFAULT_SPORT, positionName, type Sport } from "./sports";
import type { Dict } from "./i18n/sv";
import { arrowKind } from "./play";

export function taskFor(id: string, step: Step, next: Step | undefined, pieces: Piece[], t: Dict, sport: Sport = DEFAULT_SPORT): { text: string; own: boolean } {
  const own = step.notes?.[id]?.trim();
  if (own) return { text: own, own: true };
  const name = (pid: string | null | undefined) => {
    const p = pieces.find(x => x.id === pid);
    return p ? (p.label ? positionName(t, sport, p.label) : t.editor.opponentLower) : "";
  };
  const parts: string[] = [];
  const pass = step.arrows.find(a => a.kind === "pass");
  const move = step.arrows.find(a => a.kind !== "pass" && a.piece === id);
  if (move && arrowKind(move, step) === "drib") parts.push(t.tasks.drib);
  else if (move) parts.push(t.tasks.run);
  if (pass && step.ball.holder === id && next?.ball.holder) parts.push(t.tasks.passTo(name(next.ball.holder).toLowerCase()));
  if (pass && next?.ball.holder === id && step.ball.holder !== id) parts.push(t.tasks.receive);
  if (!pass && !move && step.ball.holder === id) parts.push(t.tasks.hold);
  if (!parts.length) parts.push(next ? t.tasks.holdPosition : t.tasks.finalPosition);
  const text = parts.join(", ");
  return { text: text[0].toUpperCase() + text.slice(1), own: false };
}
