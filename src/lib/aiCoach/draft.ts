/* The AI coach's play draft: a compact form of a play that Claude fills in (structured
   output, DRAFT_SCHEMA), and its conversion into real play data. The draft can't say where
   anybody stands after step 1: a player only moves through his runs, which start where he
   is, and a pass goes from the ball holder to a teammate. The conversion builds the steps the
   way the editor does (arrows on the step, the next one from stepAfter), then everything is
   checked again (checkMotion, parsePlayData) before the coach sees it.

   Claude draws our play only. The opponents (their start in a new play is Claude's) are
   moved by the defence model (src/lib/defence.ts): runs the draft gives them are left out,
   and every step the draft makes has "Motståndare automatiskt" on (Step.autoThem).

   Next steps never redo the play: every existing step is kept as it stands, and the new
   steps start from where the last one ends (`draftToNextSteps`, `appendProposal`).

   Pure: used by the server (route, tests, scripts/ai-eval.ts) and by the client. */
import type { Arrow, Piece, PlayData, Pos, Pt, Step } from "../types";
import type { Sport } from "../sports";
import { ballPoint, endState, movePiece, stepAfter, uid } from "../play";
import { dist, heading } from "../geom";
import { parsePlayData } from "../schema";
import { defend } from "../defence";

export interface DraftPoint { x: number; y: number }
export interface DraftPiece { ref: string; side: "us" | "them"; code: string; x: number; y: number }
export interface DraftRun { ref: string; path: DraftPoint[] }
export interface DraftPass { from: string; to: string; lob: boolean }
export interface DraftStep { text: string; runs: DraftRun[]; pass: DraftPass | null }
export interface Draft {
  title: string;
  /** New play: every piece and where it starts. Next steps: empty (the play has them). */
  pieces: DraftPiece[];
  /** New play: ref of our player who has the ball in step 1. Next steps: "". */
  ball: string;
  steps: DraftStep[];
}

export const MAX_DRAFT_STEPS = 8;
const MAX_PATH = 8;
const MAX_TEXT = 140; // the editor's step text limit
/** Points this far outside the rink are moved in (a repair); further out the draft is refused. */
export const REPAIR_MARGIN = 3;
/** Everything is kept this far inside the boards. */
const INSET = 0.5;

/* ---------- the JSON schema Claude answers in (structured outputs) ----------
   Only what structured outputs supports: every object closed, every property required, no
   numeric or length limits (those are checked here, in parseDraft and the conversion). */
const point = { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"], additionalProperties: false };
export const DRAFT_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: "Short name for the play, in the language asked for." },
    pieces: {
      type: "array",
      description: "New play: every player and where he stands in step 1. Next steps: an empty list.",
      items: {
        type: "object",
        properties: {
          ref: { type: "string", description: "Unique id: the position code for our players, T1, T2 ... for opponents." },
          side: { type: "string", enum: ["us", "them"] },
          code: { type: "string", description: "Position code for our players; empty for opponents." },
          x: { type: "number" },
          y: { type: "number" },
        },
        required: ["ref", "side", "code", "x", "y"],
        additionalProperties: false,
      },
    },
    ball: { type: "string", description: "New play: ref of our player with the ball in step 1. Next steps: empty." },
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string", description: "What happens in this step, one short sentence." },
          runs: {
            type: "array",
            items: {
              type: "object",
              properties: {
                ref: { type: "string" },
                path: { type: "array", items: point, description: "Waypoints after the start; the last is where he ends." },
              },
              required: ["ref", "path"],
              additionalProperties: false,
            },
          },
          pass: {
            anyOf: [
              {
                type: "object",
                properties: { from: { type: "string" }, to: { type: "string" }, lob: { type: "boolean" } },
                required: ["from", "to", "lob"],
                additionalProperties: false,
              },
              { type: "null" },
            ],
          },
        },
        required: ["text", "runs", "pass"],
        additionalProperties: false,
      },
    },
  },
  required: ["title", "pieces", "ball", "steps"],
  additionalProperties: false,
} as const;

/* ---------- structure ---------- */
type O = Record<string, unknown>;
const isObj = (v: unknown): v is O => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isPoint = (v: unknown): v is DraftPoint => isObj(v) && isNum(v.x) && isNum(v.y);

/** The draft if its shape is right (any sizes the schema can't limit are checked here), else null. */
export function parseDraft(v: unknown): Draft | null {
  if (!isObj(v) || !isStr(v.title) || !isStr(v.ball) || !Array.isArray(v.pieces) || !Array.isArray(v.steps)) return null;
  if (v.pieces.length > 60 || v.steps.length < 1 || v.steps.length > MAX_DRAFT_STEPS) return null;
  const pieceOk = (p: unknown) => isObj(p) && isStr(p.ref) && (p.side === "us" || p.side === "them") && isStr(p.code) && isNum(p.x) && isNum(p.y);
  const runOk = (r: unknown) => isObj(r) && isStr(r.ref) && Array.isArray(r.path) && r.path.length >= 1 && r.path.length <= MAX_PATH && r.path.every(isPoint);
  const passOk = (p: unknown) => p === null || (isObj(p) && isStr(p.from) && isStr(p.to) && typeof p.lob === "boolean");
  const stepOk = (s: unknown) => isObj(s) && isStr(s.text) && Array.isArray(s.runs) && s.runs.length <= 60 && s.runs.every(runOk) && passOk(s.pass);
  if (!v.pieces.every(pieceOk) || !v.steps.every(stepOk)) return null;
  return v as unknown as Draft;
}

/* ---------- conversion ---------- */
/** Why a draft (or the play made from it) was refused: codes for the logs and tests, never shown as text. */
export type Problem =
  | "noPieces" | "tooManyPieces" | "badRef" | "duplicateRef" | "unknownCode" | "duplicateCode" | "outside"
  | "noBall" | "unknownRef" | "duplicateRun" | "passNotHolder" | "passToSelf" | "passToOpponent"
  | "emptyDraft" | "teleport" | "ballJump" | "badPlay" | "piecesGiven" | "changedExisting";
export type Result<T> = { ok: true; value: T; repairs: number } | { ok: false; problems: Problem[] };

const round = (v: number) => Math.round(v * 10) / 10;

/** Keeps a point on the rink: inside it unchanged (rounded to 0.1 m), a little outside moved
    in (counted as a repair), far outside null. */
function onRink(p: DraftPoint, sport: Sport, fix: { n: number }): Pt | null {
  const { length: L, width: W } = sport;
  if (p.x < -REPAIR_MARGIN || p.x > L + REPAIR_MARGIN || p.y < -REPAIR_MARGIN || p.y > W + REPAIR_MARGIN) return null;
  const x = Math.min(L - INSET, Math.max(INSET, p.x)), y = Math.min(W - INSET, Math.max(INSET, p.y));
  if (x !== p.x || y !== p.y) fix.n++;
  return [round(x), round(y)];
}

const REF_RE = /^[A-Za-z0-9_-]{1,12}$/;

/** Refs for the pieces of an existing play (what the prompt calls them): our players by
    their position code when it is unique, else U1, U2 ...; opponents T1, T2 ... */
export function refsFor(pieces: Piece[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const p of pieces) if (p.side === "us" && p.label) count.set(p.label, (count.get(p.label) ?? 0) + 1);
  const refs = new Map<string, string>(); // ref -> piece id
  let u = 0, t = 0;
  for (const p of pieces) {
    let ref = p.side === "them" ? `T${++t}` : p.label && count.get(p.label) === 1 && REF_RE.test(p.label) ? p.label : `U${++u}`;
    while (refs.has(ref)) ref += "_";
    refs.set(ref, p.id);
  }
  return refs;
}

/** Add the draft's steps after step `base` of `steps`, the way the editor builds them: the
    moves go on the last step (a step that has moves already gets a new step after it first)
    and each next step comes from stepAfter. The steps from `base` on are returned. Of step
    `base` only its (empty) list of moves and an empty text are filled in: where everyone
    stands and faces, the ball, a text it has and its notes stay as they are. */
function addSteps(pieces: Piece[], steps: Step[], base: number, draft: DraftStep[], refs: Map<string, string>, sport: Sport, fix: { n: number }): Result<Step[]> {
  const problems = new Set<Problem>();
  const side = new Map(pieces.map(p => [p.id, p.side]));
  const s = steps.slice(0, base + 1);
  let k = base;
  /** A step the proposal makes: the opponents in it are the defence model's. */
  const made = (): Step => ({ ...stepAfter(s, k, pieces), autoThem: true });
  if (s[k].arrows.length) { s.push(made()); k++; }
  const used = draft.filter(d => d.runs.length || d.pass);
  if (!used.length) return { ok: false, problems: ["emptyDraft"] };
  if (used.length < draft.length) fix.n++; // empty steps are left out
  for (const d of used) {
    const cur = s[k];
    const arrows: Arrow[] = [];
    const end: Record<string, Pos> = { ...cur.pos };
    const ran = new Set<string>();
    for (const r of d.runs) {
      const id = refs.get(r.ref);
      if (!id || !cur.pos[id]) { problems.add("unknownRef"); continue; }
      if (side.get(id) === "them") { fix.n++; continue; } // the opponents are moved by the defence model
      if (ran.has(id)) { problems.add("duplicateRun"); continue; }
      ran.add(id);
      const from: Pt = [cur.pos[id].x, cur.pos[id].y];
      const pts: Pt[] = [from];
      for (const p of r.path) {
        const q = onRink(p, sport, fix);
        if (!q) { problems.add("outside"); continue; }
        if (dist(pts[pts.length - 1], q) >= 0.3) pts.push(q);
      }
      if (pts.length < 2 || dist(from, pts[pts.length - 1]) < 0.5) { fix.n++; continue; } // he doesn't really move: no run
      arrows.push({ id: uid(), kind: id === cur.ball.holder ? "drib" : "run", piece: id, pts });
      const e = pts[pts.length - 1];
      end[id] = { ...cur.pos[id], x: e[0], y: e[1] };
    }
    let receiver: string | null = null;
    let passDir: number | null = null;
    if (d.pass) {
      const from = refs.get(d.pass.from), to = refs.get(d.pass.to);
      if (!cur.ball.holder) problems.add("noBall");
      else if (!from || from !== cur.ball.holder) problems.add("passNotHolder");
      else if (!to || !end[to]) problems.add("unknownRef");
      else if (to === from) problems.add("passToSelf");
      else if (side.get(to) !== side.get(from)) problems.add("passToOpponent");
      else {
        // straight to where the receiver is when the pass is played: after this step's runs
        receiver = to;
        const start = ballPoint(cur.ball, end), target: Pt = [end[to].x, end[to].y];
        arrows.push({ id: uid(), kind: "pass", piece: null, pts: [start, target], ...(d.pass.lob ? { lob: true } : {}) });
        passDir = Math.round(heading(start, target));
      }
    }
    if (problems.size) continue;
    const text = (k === base && cur.text) ? cur.text : d.text.trim().slice(0, MAX_TEXT);
    s[k] = { ...cur, text, arrows };
    const next = made();
    if (receiver) {
      next.ball = { holder: receiver, x: next.pos[receiver].x, y: next.pos[receiver].y };
      const passer = cur.ball.holder!;
      // a passer standing still faces the pass (as in the editor); never in a step the play had
      if (k > base && !ran.has(passer) && passDir !== null) s.splice(k, 1, movePiece(s, k, passer, { dir: passDir })[k]);
    }
    s.push(next);
    k++;
  }
  if (problems.size) return { ok: false, problems: [...problems] };
  return { ok: true, value: s.slice(base), repairs: 0 };
}

/** A new play from a draft: pieces where the draft puts them, our team's codes from the
    sport, then the steps. */
export function draftToNewPlay(draft: Draft, sport: Sport): Result<PlayData> {
  const problems = new Set<Problem>();
  const fix = { n: 0 };
  const codes = new Set(sport.positions.map(p => p.code));
  const us = draft.pieces.filter(p => p.side === "us"), them = draft.pieces.filter(p => p.side === "them");
  if (!us.length) problems.add("noPieces");
  if (us.length > sport.players || them.length > sport.players) problems.add("tooManyPieces");
  const refs = new Map<string, string>();
  const seenCodes = new Set<string>();
  const pieces: Piece[] = [];
  const pos: Record<string, Pos> = {};
  for (const p of draft.pieces) {
    if (!REF_RE.test(p.ref)) { problems.add("badRef"); continue; }
    if (refs.has(p.ref)) { problems.add("duplicateRef"); continue; }
    let label = "";
    if (p.side === "us") {
      if (!codes.has(p.code)) { problems.add("unknownCode"); continue; }
      if (seenCodes.has(p.code)) { problems.add("duplicateCode"); continue; }
      seenCodes.add(p.code);
      label = p.code;
    }
    const at = onRink(p, sport, fix);
    if (!at) { problems.add("outside"); continue; }
    const id = uid();
    refs.set(p.ref, id);
    pieces.push({ id, side: p.side, label });
    pos[id] = { x: at[0], y: at[1], dir: p.side === "us" ? 0 : 180 };
  }
  const holder = refs.get(draft.ball);
  if (!holder || pieces.find(p => p.id === holder)?.side !== "us") problems.add("noBall");
  if (problems.size) return { ok: false, problems: [...problems] };
  const first: Step = { id: uid(), text: "", pos, ball: { holder: holder!, x: pos[holder!].x, y: pos[holder!].y }, arrows: [] };
  const built = addSteps(pieces, [first], 0, draft.steps, refs, sport, fix);
  if (!built.ok) return built;
  // the opponents from step 2 on: the defence model (every step after the first has its switch on)
  const data: PlayData = { sport: sport.id, pieces, steps: defend(built.value, pieces, sport) };
  return checked(data, data.steps, 0, sport, fix.n);
}

/** The next steps of an open play (the line being edited: `steps`) from a draft. Nothing the
    play has is redone: the value's steps are the line from `base` (its last step) to the end,
    where steps[0] is that last step with only the new moves added (when it had none; a step
    that has moves gets a new step after it instead) and the rest are new. The opponents in
    the new steps come from the defence model, from where they stand in the last step. */
export function draftToNextSteps(pieces: Piece[], steps: Step[], draft: Draft, sport: Sport): Result<{ base: number; steps: Step[] }> {
  if (draft.pieces.length) return { ok: false, problems: ["piecesGiven"] };
  const fix = { n: 0 };
  const base = steps.length - 1;
  const built = addSteps(pieces, steps, base, draft.steps, refsFor(pieces), sport, fix);
  if (!built.ok) return built;
  // only the new steps are placed: the play's own are read as they stand
  const all = defend([...steps.slice(0, base), ...built.value], pieces, sport, base);
  if (!keepsExisting(steps, all)) return { ok: false, problems: ["changedExisting"] };
  const res = checked({ pieces, steps: all, sport: sport.id }, all, base, sport, fix.n);
  return res.ok ? { ok: true, value: { base, steps: all.slice(base) }, repairs: res.repairs } : res;
}

/* ---------- existing steps are never redone ---------- */
/** What a proposal may add to the play's last step: the first new moves when it had none,
    their curves (`glide`) and a text when it had none. Everything else is the play's. */
const lastStepKept = (was: Step, now: Step) => {
  const strip = (s: Step) => Object.fromEntries(Object.entries(s).filter(([k]) => k !== "arrows" && k !== "glide" && k !== "text"));
  return JSON.stringify(strip(was)) === JSON.stringify(strip(now))
    && (was.arrows.length === 0 || JSON.stringify(was.arrows) === JSON.stringify(now.arrows))
    && (!was.text || was.text === now.text);
};

/** Is every step of `before` still in `after`, unchanged (the last one as `lastStepKept` allows)? */
export function keepsExisting(before: Step[], after: Step[]): boolean {
  const base = before.length - 1;
  if (after.length < before.length) return false;
  for (let i = 0; i < base; i++) if (after[i] !== before[i] && JSON.stringify(after[i]) !== JSON.stringify(before[i])) return false;
  return lastStepKept(before[base], after[base]);
}

/** Put an accepted proposal (the value of draftToNextSteps) into the line it was made for:
    the line's own steps stay, the last one takes only the new moves, and the new steps are
    appended. null when the line isn't the one the proposal continues (it changed meanwhile). */
export function appendProposal(line: Step[], base: number, proposal: Step[]): Step[] | null {
  const last = line[base], first = proposal[0];
  if (line.length - 1 !== base || !last || !first || first.id !== last.id || proposal.length < 2) return null;
  const ids = new Set(line.map(s => s.id));
  if (proposal.slice(1).some(s => ids.has(s.id))) return null;
  const takesMoves = last.arrows.length === 0;
  const { glide: _old, ...rest } = last;
  void _old;
  const merged: Step = {
    ...rest,
    arrows: takesMoves ? first.arrows : last.arrows,
    text: last.text || first.text,
    ...(first.glide ? { glide: first.glide } : last.glide ? { glide: last.glide } : {}),
  };
  const out = [...line.slice(0, base), merged, ...proposal.slice(1)];
  return keepsExisting(line, out) ? out : null;
}

function checked(data: PlayData, steps: Step[], from: number, sport: Sport, repairs: number): Result<PlayData> {
  const problems = checkMotion(data.pieces, steps, sport, from);
  if (problems.length) return { ok: false, problems };
  const parsed = parsePlayData(data);
  if (!parsed) return { ok: false, problems: ["badPlay"] };
  return { ok: true, value: data, repairs };
}

/** The motion rules, checked on finished steps from step `from` on: everyone on the rink,
    nobody moves without a run of his own (and a run ends where he stands next), the ball
    only changes hands through a pass from its holder to a teammate. Empty = fine. Into a
    step with "Motståndare automatiskt" (or "Placera egna övriga automatiskt") that side is
    moved by the model, without runs, so there only the other side is held to "no move
    without a run". */
export function checkMotion(pieces: Piece[], steps: Step[], sport: Sport, from = 0): Problem[] {
  const problems = new Set<Problem>();
  const ids = new Set(pieces.map(p => p.id));
  const side = new Map(pieces.map(p => [p.id, p.side]));
  const inRink = (x: number, y: number) => x >= 0 && x <= sport.length && y >= 0 && y <= sport.width;
  for (let k = Math.max(0, from); k < steps.length; k++) {
    const s = steps[k], n = steps[k + 1];
    if (Object.keys(s.pos).some(id => !ids.has(id)) || [...ids].some(id => !s.pos[id])) problems.add("unknownRef");
    if (Object.values(s.pos).some(p => !inRink(p.x, p.y))) problems.add("outside");
    for (const a of s.arrows) if (a.pts.some(([x, y]) => !inRink(x, y))) problems.add("outside");
    const movers = s.arrows.filter(a => a.kind !== "pass");
    if (new Set(movers.map(a => a.piece)).size < movers.length || s.arrows.filter(a => a.kind === "pass").length > 1) problems.add("duplicateRun");
    if (!n) continue;
    for (const id of ids) {
      const p = s.pos[id], q = n.pos[id];
      if (!p || !q) continue;
      const run = movers.find(a => a.piece === id);
      if (!run && (side.get(id) === "them" ? n.autoThem === true : n.autoUs === true)) continue;
      const target: Pt = run ? run.pts[run.pts.length - 1] : [p.x, p.y];
      if (dist(target, [q.x, q.y]) > (run ? 0.5 : 0.05)) problems.add("teleport");
    }
    const pass = s.arrows.find(a => a.kind === "pass");
    if (pass) {
      const h = s.ball.holder, r = n.ball.holder;
      if (!h) problems.add("noBall");
      else if (!r || r === h || side.get(r) !== side.get(h)) problems.add("ballJump");
    } else if (n.ball.holder !== s.ball.holder) problems.add("ballJump");
  }
  return [...problems];
}

/** Where everything is once the line's last step has played: what "next steps" start from. */
export function lastState(pieces: Piece[], steps: Step[]) {
  const last = steps[steps.length - 1];
  return last.arrows.length ? endState(last, pieces) : { pos: last.pos, ball: last.ball };
}
