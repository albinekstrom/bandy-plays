/* What Claude is told. The system prompt is frozen per sport (no dates, ids or user data),
   so it is cached across every coach and both actions; everything that changes (the coach's
   description, the open play) goes in the user message after it. */
import type { Piece, Step } from "../types";
import type { Sport } from "../sports";
import { sv } from "../i18n/sv";
import { en } from "../i18n/en";
import type { Locale } from "../i18n";
import { lastState, MAX_DRAFT_STEPS, refsFor } from "./draft";

const f = (v: number) => String(Math.round(v * 10) / 10);

/** Rules and geometry of a sport, in prose. Only bandy exists so far. */
function sportRules(sport: Sport): string {
  const L = sport.length, W = sport.width;
  if (sport.id !== "bandy") return `Sport: ${sport.id}, ${sport.players} players a side.`;
  return [
    `Sport: bandy. ${sport.players} players a side on ice (one goalkeeper), played with sticks and a small ball, much like football on ice.`,
    `Rink: ${L} m long, ${W} m wide. Our goal is in the middle of the end line x = 0 (we defend it), the opponents' goal in the middle of x = ${L} (we attack it). Goals are ${sport.goal.width} m wide, centred at y = ${f(W / 2)}.`,
    `Markings: centre line x = ${f(L / 2)} with a 5 m centre circle; at each end a penalty area, a semicircle of radius 17 m from the middle of the goal line; penalty spots 12 m out; free-stroke points on the penalty line; dashed corner-stroke lines 5 m from the end lines. Bandy's substitution zone is at the centre line on the y = 0 side (the benches).`,
    `Rules that shape a play: offside: when a teammate plays the ball, a player in the opponents' half who is nearer their goal line than both the ball and the second-last opponent (the goalkeeper counts) is offside if he takes part in the play; level with or behind the ball is never offside, and it applies from free strokes, face-offs and goal throws too; only the goalkeeper may use his hands, and only inside his own penalty area; no body checks or holding; the ball may not be played above shoulder height with the stick; corner strokes from the corner, free strokes where the foul was. Players skate fast and the ball moves faster: good plays switch sides quickly, use the width, and finish from inside or around the penalty area.`,
  ].join("\n");
}

/** The system prompt for a sport: deterministic, cached. */
export function systemPrompt(sport: Sport): string {
  const L = sport.length, W = sport.width;
  const codes = sport.positions.map(p => `${p.code} = ${sv.sports.bandy.positions[p.code] ?? p.code} (${en.sports.bandy.positions[p.code] ?? p.code})`).join("; ");
  const start = sport.start.us.map(([c, x, y]) => `${c} (${f(x)}, ${f(y)})`).join(", ");
  const them = sport.start.them.map(([x, y]) => `(${f(x)}, ${f(y)})`).join(", ");
  return `You draw tactical plays for Lovtac, a tactics board for bandy coaches. A coach describes a play in Swedish or English; you return it as a draft that the board animates step by step. The coach checks the draft before anything is saved.

# The sport
${sportRules(sport)}

# Coordinates
- Metres. x runs along the rink from 0 (our end line) to ${L} (theirs); we always attack towards +x. y runs across from 0 to ${W}.
- Seen in the direction of our attack, left (Swedish "vänster") is low y, near y = 0, and right ("höger") is high y, near y = ${W}. "Vänsterkanten" is the wing along y = 0, "högerkanten" the wing along y = ${W}.
- Directions are degrees, 0 = towards +x, 90 = towards +y.
- Every point must lie inside the rink; keep players at least 1 m from the boards and end lines.

# Our positions (code = Swedish name (English name))
${codes}
Use these codes, exactly, for our players, each code at most once. Opponents have no code.
Usual starting shape with us defending: ${start}. Opponents: ${them}.
Shift the shape to fit the situation (for example the whole team higher up when we attack).

# How a play works
- A play is a series of steps. Step 1 is the starting picture. Each draft step lists what happens from that picture to the next: runs, and at most one pass.
- Nobody teleports: a player moves only by his own run, which starts where he stands. Never repeat the start point in a run's path; the path is the waypoints after it, and the last point is where he ends. A player without a run stands still. A run in one step can be long (a sprint of 20-40 m) or short; use 1-4 waypoints, more only for a curved run.
- The ball holder's run is a dribble: he keeps the ball.
- A pass is played after all runs of the step are done, from the ball holder to a teammate on the same side, and reaches the receiver where his run ends in that same step. The receiver has the ball in the next step. "lob" true lifts it over players.
- A shot on goal is not a pass: let the shooter get into position (with the ball) in the last step, and say in that step's text that he shoots and where.
- You draw our team's play only. Never give an opponent a run: the board moves the opponents itself in every step (their nearest forward presses the ball carrier and steers him towards the side line, the rest shift with the ball). In a new play you only say where the opponents stand in step 1.
- 2-6 steps is typical, at most ${MAX_DRAFT_STEPS}. One clear idea per step.
- Each step's text is one short sentence for the players (at most 120 characters), in the language you are asked for; so is the title (at most 60 characters).

# The draft (JSON, given by the response schema)
- title: name of the play.
- pieces: new play only: every player, ref (our players: their position code; opponents: T1, T2, ...), side "us" or "them", code (ours: position code; opponents: ""), x, y where he stands in step 1. Give all ${sport.players} of ours and all ${sport.players} opponents unless the coach asks for fewer.
- ball: new play only: ref of our player who has the ball in step 1.
- steps: each with text, runs (ref and path of {x, y}) and pass ({from, to, lob} or null). from must be whoever has the ball at that moment.
- Next steps of an existing play: pieces must be an empty list and ball "". Use only the refs you are given. You continue the play: your first step starts exactly where everyone and the ball are after the play's last step. Never redraw, repeat or change what the play already has, even if the coach's description retells it: draw only what comes after.

Follow the coach's description as closely as the rules above allow. If something in it is impossible on the board (a pass to an opponent, a player who isn't there), choose the closest thing that works.`;
}

const lang = (l: Locale) => (l === "sv" ? "Swedish" : "English");

/** What of the open play's own text goes into the prompt: the last step texts, each cut, and
    the name; no tags or comments. Keeps the input (and its cost) bounded however long the play. */
export const PROMPT_STEP_TEXTS = 8, PROMPT_STEP_TEXT_CHARS = 140, PROMPT_NAME_CHARS = 80;
/** Free text from the play: one line, no tag brackets, at most `max` characters. */
const plain = (v: string, max: number) => v.replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);

/** The user message for a new play. */
export function newPlayMessage(description: string, locale: Locale): string {
  return `Action: a new play.
Language for the title and step texts: ${lang(locale)}.
The coach's description:
<description>
${description}
</description>`;
}

/** The user message for the next steps of an open play: where everyone stands now. */
export function nextStepsMessage(description: string, locale: Locale, pieces: Piece[], steps: Step[], name: string): string {
  const refs = refsFor(pieces);
  const refOf = new Map([...refs].map(([ref, id]) => [id, ref]));
  const side = new Map(pieces.map(p => [p.id, p.side]));
  const now = lastState(pieces, steps);
  const line = (id: string) => {
    const p = now.pos[id];
    return p ? `${refOf.get(id)} ${side.get(id)} (${f(p.x)}, ${f(p.y)}) facing ${Math.round(p.dir)}` : null;
  };
  const holder = now.ball.holder ? refOf.get(now.ball.holder) : null;
  const texts = steps.map((s, i) => plain(s.text, PROMPT_STEP_TEXT_CHARS) ? `${i + 1}. ${plain(s.text, PROMPT_STEP_TEXT_CHARS)}` : null)
    .filter(Boolean).slice(-PROMPT_STEP_TEXTS);
  return `Action: the next steps of an existing play.
Language for the step texts: ${lang(locale)}.
The play: <name>${plain(name, PROMPT_NAME_CHARS)}</name>, ${steps.length} steps so far.${texts.length ? `\nIts ${texts.length < steps.length ? "latest " : ""}step texts:\n${texts.join("\n")}` : ""}
Where everyone stands after its last step (ref side (x, y) facing degrees):
${pieces.map(p => line(p.id)).filter(Boolean).join("\n")}
Ball: ${holder ? `with ${holder}` : `free at (${f(now.ball.x)}, ${f(now.ball.y)})`}.
Draw only the steps that come after this; the play's own steps stay as they are.
The coach's description of what happens next:
<description>
${description}
</description>`;
}
