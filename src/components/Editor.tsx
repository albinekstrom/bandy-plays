"use client";
/* The play editor: draw on the rink step by step, then play it back.
   Play mode also has branch choices, a quiz, passing lanes and the 3D view;
   readOnly (a shared link, a player, or a play for a sport this version doesn't know)
   is play mode only, without saving. demo (the open /demo) saves through its callback into
   the visitor's browser instead of the API, and shows what needs an account locked.
   premium (access.ts, decided by the page: the team's plan, or the demo's days): the 3D view,
   video export, presentation and the analysis tools (passing lanes, space map and space
   ahead, pass suggestions, "if he keeps the ball"). Without it they show locked, with a link to /premium.
   offline (the offline page, OfflineView): a copy kept on the device, read only, with no
   comments; a coach can still present it (Premium as the copy was saved). */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { pollWhileVisible } from "@/lib/poll";
import { onFlush } from "@/lib/unsaved";
import { dataOf } from "@/lib/schema";
import dynamic from "next/dynamic";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Arrow, ArrowKind, Piece, Play, PlayData, Pt, Step } from "@/lib/types";
import { knownSport, positionCode, positionName, sportById, sportOf, zoneOf } from "@/lib/sports";
import { useT } from "@/lib/i18n/client";
import Icon from "./Icon";
import { clamp, dist, fitStroke, heading, pathD, spline } from "@/lib/geom";
import {
  arrowCurve, arrowKind, ballPoint, endState, holderRun, lobArc, passOrigin, runHandles, frameAt, movePiece, nearestPiece, placeFromStart, plan, runEndDir, selfPasses, skatedBefore, stepAfter, stillFrame, uid, type Frame, type Plan,
} from "@/lib/play";
import { choicesAt, everyStep, lineName, lineSteps, ownFrom, receiverAt, settleLines, writeLine, type Line } from "@/lib/lines";
import { laneStatus, type Lane } from "@/lib/lanes";
import { autoPlacedBy, setStepAuto, withAuto } from "@/lib/defence";
import { appendProposal } from "@/lib/aiCoach/draft";
import { spaceControl, CELL } from "@/lib/space";
import { AHEAD, frameAhead, holderAhead, timeline } from "@/lib/future";
import { keepBall } from "@/lib/keep";
import { suggestPasses } from "@/lib/suggest";
import { taskFor } from "@/lib/tasks";
import Rink from "./Rink";
import Comments from "./Comments";
import AiCoach from "./AiCoach";
import { load3d } from "./load3d";
import { DemoBanner, Locked, LockIcon, GET_URL } from "./Demo";
import { useClub } from "@/lib/club";
import type { Role } from "@/lib/users";
import type { ScreenState } from "./RemoteControl";

// three.js is only loaded when someone opens the 3D view
const View3D = dynamic(load3d, { ssr: false });
const VideoExport = dynamic(() => import("./VideoExport"), { ssr: false });

let mapCanvas: HTMLCanvasElement | undefined; // the space map is painted here, then shown as an image

type Tool = "move" | "run" | "pass" | "lob" | "dir" | "erase";
type Mode = "play" | "edit";
const TOOL_IDS: Tool[] = ["move", "run", "pass", "lob", "dir", "erase"];
const REACH = 3.2; // metres: generous for fingers

type Drag =
  | { kind: "piece"; id: string }
  | { kind: "dir"; id: string }
  | { kind: "bend"; arrow: string; piece: string; index: number; handles: Pt[] }
  | { kind: "stroke"; arrow: ArrowKind; piece: string | null; pts: Pt[]; lob?: boolean };

type Save = "saved" | "saving" | "dirty" | "error" | "tooBig" | "conflict";
type PlayOpts = { line?: Line; skipAsk?: number; onDone?: () => void };
interface Choice { k: number; sub: string; options: { line: Line; name: string; badge: string | null }[]; pick: (l: Line) => void }
interface Quiz {
  k: number; score: number; asked: number; done: boolean;
  q: { passer: string | null; answers: { line: Line; receiver: string }[] } | null;
  feedback: { ok: boolean; tapped: string; right: string[] } | null;
}

/** The player a "Min uppgift" link is for: by piece id, or by label for links made before ids. */
function rolePiece(pieces: Piece[], role: string | undefined) {
  if (!role) return undefined;
  const us = pieces.filter(p => p.side === "us");
  return us.find(p => p.id === role) ?? us.find(p => p.label === role);
}

/** A popover that closes on Esc (focus back on its button) and on a press outside it and its button. */
function usePopover(open: boolean, box: React.RefObject<HTMLElement | null>, button: React.RefObject<HTMLElement | null>, close: () => void) {
  const closeRef = useRef(close);
  useLayoutEffect(() => { closeRef.current = close; });
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const el = e.target as Node;
      if (!box.current?.contains(el) && !button.current?.contains(el)) closeRef.current();
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { closeRef.current(); button.current?.focus(); } };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, [open, box, button]);
}

export default function Editor({ initial, readOnly: readOnlyProp = false, shared = false, role, present = false, remote = false, me, demo, premium = false, ai = false, offline = false }: {
  initial: Play;
  // the open demo: saves stay in this browser, no API calls; daysLeft: of its premium (0 = over)
  demo?: { save: (play: { name: string } & PlayData) => void; daysLeft: number };
  premium?: boolean; // the team has Premium (or the demo's premium days are left): see above
  ai?: boolean; // a trainer: "AI-förslag" in edit mode (without Premium its panel says so, with a link)
  me?: { name: string; role: Role }; // the logged-in user (not on shared links): comments
  readOnly?: boolean;
  shared?: boolean;  // opened from a share link (no login): no way back to the list
  role?: string;     // a shared "Min uppgift" link: the id of the player it is for (older links: his label)
  present?: boolean; // presentation mode: big screen, keyboard/clicker and phone remote
  remote?: boolean;  // presentation with the phone remote (trainers only; the API refuses others)
  offline?: boolean; // a copy kept on the device, shown without network (see above)
}) {
  const t = useT();
  const club = useClub(); // the team's name, on a shared link
  // a play from a newer version (unknown sport): watch only, never write to it
  const unknownSport = !knownSport(initial);
  const readOnly = readOnlyProp || unknownSport;
  const [name, setName] = useState(initial.name);
  // all of the play's data, fields this version doesn't know included, so saving never drops them
  const [data, setDataRaw] = useState<PlayData>(() => ({ ...dataOf(initial as unknown as Record<string, unknown>), variants: initial.variants ?? [] }));
  // every change goes through here: the steps that have "Motståndare automatiskt" or "Placera
  // egna övriga automatiskt" on are placed again after it (src/lib/defence.ts). Opening a play
  // never comes here, so it is never rewritten.
  const setData = useCallback((fn: (d: PlayData) => PlayData) => setDataRaw(prev => {
    const next = fn(prev);
    return next === prev ? prev : withAuto(next);
  }), []);
  const [past, setPast] = useState<PlayData[]>([]);
  const [line, setLine] = useState<Line>(null);
  const [k, setK] = useState(0);
  const [tool, setTool] = useState<Tool>("move");
  const [showThem, setShowThem] = useState(true);
  const [draft, setDraft] = useState<Drag | null>(null);
  const [anim, setAnim] = useState<{ from: number; u: number; plan: Plan } | null>(null);
  const [save, setSave] = useState<Save>("saved");
  const [portrait, setPortrait] = useState(false);
  const [viewer, setViewer] = useState<string | null>(() =>
    rolePiece(initial.pieces, role)?.id ?? null);
  // finished plays open for watching; a fresh one opens for drawing
  const [mode, setMode] = useState<Mode>(readOnly || initial.steps.length > 1 ? "play" : "edit");
  const [show3d, setShow3d] = useState(false);
  const [lanesOn, setLanes] = useState(false);
  const lanes = premium && lanesOn; // the analysis tools are Premium: never on without it
  const [choice, setChoice] = useState<Choice | null>(null);
  const [quiz, setQuiz] = useState<Quiz | null>(null);
  // the public link: the first click only explains it and asks; "Skapa länk" makes it (failed: the request did not)
  const [share, setShare] = useState<{ open: boolean; token: string | null; copied: boolean; busy: boolean; failed?: boolean; copiedRole?: string }>(
    { open: false, token: initial.shareToken ?? null, copied: false, busy: false });
  const [speed, setSpeed] = useState(1);
  const [spaceOn, setSpace] = useState(false);
  const space = premium && spaceOn;
  const [ahead, setAhead] = useState(0); // the space map this many seconds ahead
  const [suggestOn, setSuggest] = useState(false); // the two best passes from the ball carrier
  const suggest = premium && suggestOn;
  const [keepOn, setKeep] = useState(false); // "Om han behåller bollen"
  const keep = premium && keepOn;
  const [viewMenu, setViewMenu] = useState(false); // "Visning": tempo, size, opponents, analysis, video, TV
  const [askRemove, setAskRemove] = useState(false); // "Vill du ta bort?" before the last step goes
  const viewRef = useRef<HTMLDivElement>(null);
  const viewBtn = useRef<HTMLButtonElement>(null);
  const shareRef = useRef<HTMLDivElement>(null);
  const shareBtn = useRef<HTMLButtonElement>(null);
  // both popovers close on Esc (focus back on their button) and on a tap outside them
  usePopover(share.open, shareRef, shareBtn, () => setShare(s => ({ ...s, open: false })));
  usePopover(viewMenu, viewRef, viewBtn, () => setViewMenu(false));
  // player size on the rink in play mode (a per-viewer convenience, remembered in this browser);
  // the TV has its own, biggest unless changed there
  const sizeKey = present ? "bp-size-tv" : "bp-size";
  const [bigness, setBigness] = useState(present ? 1.5 : 1.25);
  useEffect(() => {
    // read after mount, so the server render and the first client render agree
    const load = () => {
      try {
        const v = Number(localStorage.getItem(sizeKey));
        if (v >= 1 && v <= 1.75) setBigness(v);
        else if (matchMedia("(max-width: 700px)").matches) setBigness(1.5); // a phone's small rink: biggest unless chosen
      } catch { /* storage blocked */ }
    };
    load();
  }, [sizeKey]);
  const pickSize = (v: number) => { setBigness(v); try { localStorage.setItem(sizeKey, String(v)); } catch { /* storage blocked */ } };
  const [video, setVideo] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [selArrow, setSelArrow] = useState<string | null>(null); // run tapped to reshape
  const [aiOpen, setAiOpen] = useState(false); // "AI-förslag": next steps proposed from the last step
  const [notice, setNotice] = useState<string | null>(null); // why something can't be done // player picked in edit mode (for his task)
  const lastTap = useRef<{ id: string; at: number } | null>(null);
  const quizTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const svgRef = useRef<SVGSVGElement>(null);
  const worldRef = useRef<SVGGElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const dataRef = useRef(data);
  const lineRef = useRef(line);
  const speedRef = useRef(speed);
  useLayoutEffect(() => { dataRef.current = data; lineRef.current = line; speedRef.current = speed; }, [data, line, speed]);

  const steps = useMemo(() => lineSteps(data, line), [data, line]);
  const kk = Math.min(k, steps.length - 1);
  const step = steps[kk];
  const next = steps[kk + 1] as Step | undefined;
  const pieceById = useMemo(() => Object.fromEntries(data.pieces.map(p => [p.id, p])), [data.pieces]);
  const visible = useMemo(() => data.pieces.filter(p => showThem || p.side === "us"), [data.pieces, showThem]);
  // the play's sport: surface size, markings, position names (plays without one are bandy)
  const sport = sportOf(data);
  const L = sport.length, W = sport.width, MIDY = W / 2;
  const zone = zoneOf(data, sport);
  const posName = (code: string) => positionName(t, sport, code);
  const variants = data.variants ?? [];
  const own = ownFrom(data, line);
  const roleId = rolePiece(data.pieces, role)?.id ?? null;
  const labelOf = (id: string | null | undefined) => {
    const p = id ? pieceById[id] : undefined;
    return p ? (p.label ? positionCode(t, sport, p.label) : t.editor.opponentCode) : "";
  };
  /** The position code stored on a piece (not translated), or null for an opponent. */
  const codeOf = (id: string | null | undefined) => (id ? pieceById[id]?.label || null : null);
  const nameOf = (id: string | null | undefined) => {
    const p = id ? pieceById[id] : undefined;
    return p ? (p.label ? posName(p.label) : t.editor.opponent) : t.editor.ballHolder;
  };

  /* ---------- history ---------- */
  const snapshot = useCallback(() => setPast(p => [...p.slice(-49), dataRef.current]), []);
  const commit = useCallback((fn: (d: PlayData) => PlayData) => {
    setPast(p => [...p.slice(-49), dataRef.current]);
    setData(fn);
  }, [setData]);
  /** Change the steps of the line being edited (shared steps land in the main line). */
  // an edit in step kk is carried through the later steps (and branches sharing it), so nobody teleports
  const commitLine = (fn: (s: Step[], d: PlayData) => Step[]) => commit(d => settleLines(d, writeLine(d, line, fn(lineSteps(d, line), d)), line, kk));
  const setSteps = (fn: (s: Step[]) => Step[]) => setData(d => writeLine(d, line, fn(lineSteps(d, line))));
  const undo = useCallback(() => {
    if (!past.length) return;
    const prev = past[past.length - 1];
    setDataRaw(prev);
    setPast(past.slice(0, -1));
    const ln = prev.variants?.some(v => v.id === lineRef.current) ? lineRef.current : null;
    setLine(ln);
    setK(x => Math.min(x, lineSteps(prev, ln).length - 1));
  }, [past]);

  /* ---------- autosave ----------
     One request at a time. `acked` is what the server has confirmed and `shown` is what
     the editor shows; after every response they are compared again, so a change made while
     a save was in flight (an undo back to the saved state included) is always saved too.
     Each save names the revision it builds on: if someone else saved in between, the
     server answers 409, nothing is overwritten and the coach picks a version. */
  const shown = useRef("");
  const acked = useRef<string | null>(null); // set to the play as loaded: what the server has, so opening never writes
  const revRef = useRef(initial.revision ?? 0);
  const inFlight = useRef<Promise<void> | null>(null);
  const demoRef = useRef(demo);
  useLayoutEffect(() => { demoRef.current = demo; });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const conflict = useRef(false);
  const failed = useRef<false | "error" | "tooBig">(false); // tooBig: the server refused the size (413)
  const unsaved = useCallback(() => acked.current !== null && (shown.current !== acked.current || inFlight.current !== null), []);
  const status = useCallback((): Save => (conflict.current ? "conflict" : failed.current ? failed.current
    : inFlight.current ? "saving" : shown.current !== acked.current ? "dirty" : "saved"), []);

  /** Save until the server has what the editor shows; resolves when idle. force: overwrite after a conflict. */
  const saveNow = useCallback((force = false): Promise<void> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (inFlight.current) return inFlight.current; // it checks the draft again when it's done
    if ((conflict.current && !force) || shown.current === acked.current) { setSave(status()); return Promise.resolve(); }
    const run = (async () => {
      let overwrite = force;
      while (shown.current !== acked.current && (!conflict.current || overwrite)) {
        const sent = shown.current;
        // the demo keeps its plays in this browser: no request, nothing to conflict with
        if (demoRef.current) { demoRef.current.save(JSON.parse(sent)); acked.current = sent; continue; }
        setSave("saving");
        try {
          const res = await fetch(`/api/plays/${initial.id}`, {
            method: "PUT", headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...JSON.parse(sent), rev: overwrite ? undefined : revRef.current }),
          });
          if (res.status === 409) { conflict.current = true; break; }
          if (!res.ok) { failed.current = res.status === 413 ? "tooBig" : "error"; break; }
          revRef.current = ((await res.json()) as { revision: number }).revision;
          acked.current = sent;
          conflict.current = overwrite = false;
          failed.current = false;
        } catch { failed.current = "error"; break; }
      }
      inFlight.current = null;
      setSave(status());
    })();
    inFlight.current = run;
    return run;
  }, [initial.id, status]);

  useEffect(() => {
    if (readOnly) return;
    shown.current = JSON.stringify({ name, ...data });
    acked.current ??= shown.current;
    failed.current = false;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (conflict.current) return; // wait for the coach's choice
    // back to what the server has (an undo): nothing to save, unless a save is under way (it rechecks)
    timer.current = setTimeout(() => { void saveNow(); }, shown.current === acked.current ? 0 : 700);
  }, [name, data, readOnly, saveNow]);

  // every way out saves first: "Ladda om" and links in the app wait for the save loop, closing
  // the tab asks. The browser's back button stays in the app, so the same save loop simply keeps
  // running after the editor is gone and finishes with what the coach last saw.
  const flush = useCallback(async () => { await saveNow(); return !unsaved() && !conflict.current; }, [saveNow, unsaved]);
  const router = useRouter();
  const leave = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (readOnly || !unsaved()) return;
    e.preventDefault();
    const href = e.currentTarget.getAttribute("href")!;
    void flush().then(ok => { if (ok) router.push(href); });
  };
  useEffect(() => {
    if (readOnly) return;
    const off = onFlush(flush);
    const warn = (e: BeforeUnloadEvent) => { if (unsaved()) e.preventDefault(); };
    addEventListener("beforeunload", warn);
    return () => {
      off();
      removeEventListener("beforeunload", warn);
      if (unsaved() || timer.current) void saveNow(); // the one save loop, no second write path
    };
  }, [readOnly, flush, unsaved, saveNow]);

  /* ---------- phones are view-only for now: no edit mode ---------- */
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const mq = matchMedia("(max-width: 700px), (pointer: coarse) and (max-height: 500px)");
    const on = () => {
      setPhone(mq.matches);
      if (mq.matches) setMode("play");
    };
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  /* ---------- standing rink on narrow portrait screens ---------- */
  useEffect(() => {
    const mq = matchMedia("(max-width: 700px) and (orientation: portrait)");
    const on = () => setPortrait(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  /* ---------- playback ---------- */
  const playing = anim !== null;
  const playRef = useRef<{ raf: number } | null>(null);

  const stop = useCallback(() => {
    if (playRef.current) cancelAnimationFrame(playRef.current.raf);
    playRef.current = null;
    setAnim(null);
  }, []);

  /** Pop the "who gets the ball?" choice for a branch at step k. */
  function askBranch(at: number, ln: Line, then: (l: Line) => void) {
    const d = dataRef.current;
    const lines = choicesAt(d, ln, at);
    setChoice({
      k: at,
      sub: t.editor.branchSub(nameOf(lineSteps(d, ln)[at]?.ball.holder), lines.length),
      options: lines.map(l => ({ line: l, name: lineName(d, l, t.editor.mainLine), badge: codeOf(receiverAt(d, l, at)) })),
      pick: l => { setChoice(null); setLine(l); then(l); },
    });
  }

  function play(from: number, all: boolean, o: PlayOpts = {}) {
    const ln = o.line !== undefined ? o.line : lineRef.current;
    const d = dataRef.current;
    if (playRef.current) cancelAnimationFrame(playRef.current.raf);
    playRef.current = null;
    if (o.skipAsk !== from && choicesAt(d, ln, from).length > 1) {
      setAnim(null);
      setK(from);
      askBranch(from, ln, l => play(from, all, { ...o, line: l, skipAsk: from }));
      return;
    }
    const st = lineSteps(d, ln);
    if (from >= st.length - 1) { setAnim(null); o.onDone?.(); return; }
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let cur = from;
    let t0 = -1; // set on the first frame
    let motion = plan(st[cur], st[cur + 1]);
    let dur = still ? 1 : (motion.T * 1000) / speedRef.current;
    const tick = (now: number) => {
      if (t0 < 0) t0 = now;
      const u = (now - t0) / dur;
      if (u < 1) {
        setAnim({ from: cur, u, plan: motion });
        playRef.current = { raf: requestAnimationFrame(tick) };
        return;
      }
      cur++;
      setK(cur);
      setAnim(null);
      if (all && choicesAt(dataRef.current, ln, cur).length > 1) {
        playRef.current = null;
        const at = cur;
        askBranch(at, ln, l => play(at, true, { ...o, line: l, skipAsk: at }));
        return;
      }
      if (all && cur < st.length - 1) {
        t0 = now + 450; // short breath on each step
        motion = plan(st[cur], st[cur + 1]);
        dur = still ? 1 : (motion.T * 1000) / speedRef.current;
        const wait = (n: number) => {
          if (n < t0) { playRef.current = { raf: requestAnimationFrame(wait) }; return; }
          tick(n);
        };
        playRef.current = { raf: requestAnimationFrame(wait) };
        return;
      }
      playRef.current = null;
      o.onDone?.();
    };
    setK(from);
    playRef.current = { raf: requestAnimationFrame(tick) };
  }

  useEffect(() => () => {
    if (playRef.current) cancelAnimationFrame(playRef.current.raf);
    if (quizTimer.current) clearTimeout(quizTimer.current);
  }, []);

  /* ---------- quiz: who should the ball go to? ---------- */
  function quizAt(at: number, ln: Line, score: number, asked: number) {
    const d = dataRef.current;
    const st = lineSteps(d, ln);
    const lines = choicesAt(d, ln, at);
    if (at >= st.length - 1 && lines.length <= 1) {
      setQuiz({ k: at, score, asked, done: true, q: null, feedback: null });
      return;
    }
    const answers = lines.map(l => ({ line: l, receiver: receiverAt(d, l, at) })).filter((a): a is { line: Line; receiver: string } => !!a.receiver);
    setLine(ln);
    setK(at);
    if (!answers.length) {
      // nothing to ask here: play on along the first line
      const l = lines[0];
      setQuiz({ k: at, score, asked, done: false, q: null, feedback: null });
      play(at, false, { line: l, skipAsk: at, onDone: () => quizAt(at + 1, l, score, asked) });
      return;
    }
    setQuiz({ k: at, score, asked, done: false, q: { passer: st[at].ball.holder, answers }, feedback: null });
  }
  function answer(id: string) {
    if (!quiz?.q || quiz.feedback) return;
    const hit = quiz.q.answers.find(a => a.receiver === id);
    const score = quiz.score + (hit ? 1 : 0), asked = quiz.asked + 1, at = quiz.k;
    const l = hit ? hit.line : quiz.q.answers[0].line;
    setQuiz({ ...quiz, score, asked, feedback: { ok: !!hit, tapped: id, right: quiz.q.answers.map(a => a.receiver) } });
    quizTimer.current = setTimeout(() => {
      setQuiz(q => (q ? { ...q, q: null, feedback: null } : q));
      setLine(l);
      play(at, false, { line: l, skipAsk: at, onDone: () => quizAt(at + 1, l, score, asked) });
    }, 1600);
  }
  function startQuiz() {
    stop();
    setChoice(null);
    setViewer(null);
    if (quizTimer.current) clearTimeout(quizTimer.current);
    quizAt(0, null, 0, 0);
  }
  function endQuiz() {
    if (quizTimer.current) clearTimeout(quizTimer.current);
    stop();
    setQuiz(null);
  }
  const quizAsking = !!quiz?.q && !quiz.feedback;

  /* ---------- what to draw ---------- */
  const shownStep = anim ? steps[anim.from] : step;
  // in edit mode, a faint ball where the dribble takes it: at the end of the run, or where the pass leaves
  const stepEnd = useMemo(() => (next ? { pos: next.pos, ball: next.ball } : endState(step, data.pieces)), [next, step, data.pieces]);
  const ghostBall: Pt | null = mode === "edit" && !anim && holderRun(step)
    ? (next && step.arrows.some(a => a.kind === "pass") ? passOrigin(step, next) : ballPoint({ ...stepEnd.ball, holder: step.ball.holder }, stepEnd.pos))
    : null;
  // a run tapped in edit mode shows points along it to reshape it
  const bendArrow = mode === "edit" && !playing && selArrow && (tool === "move" || tool === "run")
    ? step.arrows.find(a => a.id === selArrow && a.kind !== "pass") : undefined;
  const handles: Pt[] = draft?.kind === "bend" ? draft.handles : bendArrow ? runHandles(bendArrow, step, next) : [];
  const shownNext = anim ? steps[anim.from + 1] : next;
  const screenStep = anim ? anim.from : kk;
  const frame: Frame = anim ? frameAt(anim.plan, anim.u * anim.plan.T) : stillFrame(step);

  // open, risky and closed passes from the ball carrier, when standing still
  const laneList = useMemo(() => {
    if (!lanes || mode !== "play" || anim) return [];
    const h = step.ball.holder, side = h ? pieceById[h]?.side : undefined;
    if (!h || !side) return [];
    const from = ballPoint(step.ball, step.pos);
    const opps = data.pieces.filter(p => p.side !== side && step.pos[p.id]).map(p => step.pos[p.id]);
    return data.pieces
      .filter(p => p.side === side && p.id !== h && step.pos[p.id])
      .map(p => ({ id: p.id, to: [step.pos[p.id].x, step.pos[p.id].y] as Pt, ...laneStatus(from, [step.pos[p.id].x, step.pos[p.id].y], opps) }));
  }, [lanes, mode, anim, step, data.pieces, pieceById]);
  const laneCount = (s: Lane) => laneList.filter(l => l.status === s).length;

  // the moment on screen: a still step, or how far playback has come into the move from it
  // (only planned when an overlay needs it, so drags and typing don't pay for it)
  const plans = useMemo(() => (space || suggest || keep ? timeline(steps, data.pieces) : []), [space, suggest, keep, steps, data.pieces]);
  const baseK = anim ? anim.from : kk;
  const baseT = anim ? anim.u * anim.plan.T : 0;

  // the space map's moment: now, or 1–3 s ahead along the planned motion. During playback it
  // moves on in tenths of a second (it is an image; ten a second is smooth enough and cheap).
  // Never ahead during a quiz: it would show the runs the quiz hides.
  const lookAhead = quiz ? 0 : ahead;
  const aheadT = Math.round((baseT + lookAhead) * 10) / 10;
  const aheadPos = useMemo(() => {
    if (!space) return null;
    return aheadT === 0 ? step.pos : frameAhead(plans, steps, baseK, aheadT, 0).pos;
  }, [space, aheadT, step.pos, plans, steps, baseK]);

  // who gets there first: a soft blue (ours) / grey (theirs) map
  const spaceImg = useMemo(() => {
    if (!aheadPos || typeof document === "undefined") return null;
    const { cols, rows, grid } = spaceControl(data.pieces, aheadPos, sportById(data.sport));
    const c = mapCanvas ??= document.createElement("canvas"); // one, reused: playback redraws it ten times a second
    c.width = cols; c.height = rows;
    const g = c.getContext("2d");
    if (!g) return null;
    const img = g.createImageData(cols, rows);
    let ours = 0;
    for (let i = 0; i < grid.length; i++) {
      const m = grid[i], a = Math.min(1, Math.abs(m) / 1.2);
      const j = i * 4;
      if (m > 0) ours++;
      img.data[j] = m > 0 ? 0 : 107;
      img.data[j + 1] = m > 0 ? 87 : 119;
      img.data[j + 2] = m > 0 ? 168 : 133;
      img.data[j + 3] = Math.round(40 + 120 * a);
    }
    g.putImageData(img, 0, 0);
    return { href: c.toDataURL(), w: cols * CELL, h: rows * CELL, ourShare: Math.round(100 * ours / grid.length) };
  }, [aheadPos, data.pieces, data.sport]);
  const ourShare = spaceImg?.ourShare ?? 0;

  // the two best passes for whoever has the ball at this moment (not while the quiz asks: it
  // would give the answer away); cheap enough (~0.2 ms) to follow playback frame by frame
  // an opponent's passes only while the opponents are shown (else they'd point at hidden players)
  const holderNow = anim ? holderAhead(plans, steps, anim.from, baseT) : step.ball.holder;
  const holderShown = !!holderNow && (showThem || pieceById[holderNow]?.side === "us");
  const suggestions = suggest && !quizAsking && holderNow && holderShown
    ? suggestPasses({
      pieces: data.pieces, holder: holderNow, ball: frame.ball, now: frame.pos,
      at: s => frameAhead(plans, steps, baseK, baseT, s).pos, sport,
    })
    : [];
  // "Om han behåller bollen": the holder keeps skating instead of passing, the opponents close in
  // (src/lib/keep.ts). In playback his heading and turn come from the last fifth of a second.
  // On a still step he sets off the way his drawn run from it starts.
  const keepBack = anim ? Math.min(0.2, baseT) : 0;
  const keepInfo = (() => {
    if (!keep || quiz || !holderNow || !holderShown) return null;
    if (anim) return keepBall(data.pieces, frame.pos, holderNow, sport, keepBack > 0 ? frameAt(anim.plan, baseT - keepBack).pos : null, keepBack);
    const soon = plans[kk] ? frameAt(plans[kk], 0.4).pos[holderNow] : undefined, here = step.pos[holderNow];
    const off = soon && here && dist([soon.x, soon.y], [here.x, here.y]) > 0.15 ? heading([here.x, here.y], [soon.x, soon.y]) : null;
    return keepBall(data.pieces, frame.pos, holderNow, sport, null, 0, off);
  })();
  const suggestText = suggestions.map((sg, i) =>
    t.editor.suggestItem(i + 1, labelOf(sg.id), sg.reasons.map(r => t.editor.reasons[r]).join(", ")));

  /* ---------- pointer → rink coordinates ---------- */
  const toWorld = (e: React.PointerEvent): Pt => {
    const g = worldRef.current!;
    const m = g.getScreenCTM()!.inverse();
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
    return [p.x, p.y];
  };

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button > 0) return;
    if (mode === "play") {
      const id = nearestPiece(visible, frame.pos, toWorld(e), REACH);
      if (quiz) { if (id && quizAsking) answer(id); return; }
      // tap: show his field of view; tap again quickly: stand in his skates (3D)
      const now = e.timeStamp;
      if (id && premium && lastTap.current?.id === id && now - lastTap.current.at < 400) {
        lastTap.current = null;
        open3d();
        return;
      }
      lastTap.current = id ? { id, at: now } : null;
      setViewer(id);
      return;
    }
    if (playing) return;
    const p = toWorld(e);
    const pos = step.pos;
    let d: Drag | null = null;

    const hi = handles.findIndex(h => dist(p, h) < 1.4);
    const tapped = (tool === "move" || tool === "run") && !(nearestPiece(visible, pos, p, 1.8))
      ? step.arrows.find(a => a.kind !== "pass" && arrowCurve(a, step, next).some(q => dist(p, q) < 1.2)) : undefined;
    if (bendArrow?.piece && hi >= 0) {
      d = { kind: "bend", arrow: bendArrow.id, piece: bendArrow.piece, index: hi, handles };
    } else if (tapped) {
      setSelArrow(tapped.id); // tap a run: show its points
      return;
    } else if (tool === "move") {
      // the ball can't be dragged: it follows its holder and only moves with a pass
      const id = nearestPiece(visible, pos, p, REACH);
      setSelArrow(null);
      const placed = id && kk > 0 ? autoPlacedBy(steps, data.pieces, kk, id) : null;
      if (id && placed) {
        // placed automatically on the way here: dragging him would only be undone
        setSel(id);
        setNotice(placed === "them" ? t.editor.autoThemMove : t.editor.autoUsMove);
      } else if (id && kk > 0 && skatedBefore(steps, kk, id)) {
        setSel(id);
        setNotice(t.editor.skatedBefore(labelOf(id)));
      } else if (id) { d = { kind: "piece", id }; setSel(id); setNotice(null); }
      else setSel(null);
    } else if (tool === "run") {
      const id = nearestPiece(visible, pos, p, REACH);
      if (id) d = { kind: "stroke", arrow: id === step.ball.holder ? "drib" : "run", piece: id, pts: [[pos[id].x, pos[id].y]] };
    } else if (tool === "pass" || tool === "lob") {
      // a pass is its own phase after the step's runs: from where the ball is when they are done
      const holder = step.ball.holder;
      const from = ballPoint(step.ball, stepEnd.pos);
      const holderNear = holder && nearestPiece(visible, stepEnd.pos, p, REACH) === holder;
      if (dist(p, from) < REACH || holderNear) d = { kind: "stroke", arrow: "pass", piece: null, pts: [from], lob: tool === "lob" };
    } else if (tool === "dir") {
      const id = nearestPiece(visible, pos, p, REACH);
      if (id) d = { kind: "dir", id };
    } else if (tool === "erase") {
      erase(p);
      return;
    }
    if (!d) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic or stale pointer */ }
    if (d.kind !== "stroke") snapshot();
    dragRef.current = d;
    setDraft(d);
  };

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const p: Pt = [clamp(toWorld(e)[0], -1, L + 1), clamp(toWorld(e)[1], 0, W)];
    if (d.kind === "piece") {
      // placed from step 1, so he never jumps between steps
      setSteps(s => placeFromStart(s, d.id, { x: p[0], y: p[1] }));
    } else if (d.kind === "bend") {
      // the run goes through all its points; only the dragged one moves
      const hs = d.handles.map((h, j) => (j === d.index ? p : h));
      const nd = { ...d, handles: hs };
      dragRef.current = nd;
      setDraft(nd);
      setSteps(s => s.map((st, i) => (i !== kk ? st : {
        ...st,
        arrows: st.arrows.map(a => (a.id !== d.arrow ? a : { id: a.id, kind: a.kind, piece: a.piece, pts: [a.pts[0], ...hs, a.pts[a.pts.length - 1]] })),
      })));
    } else if (d.kind === "dir") {
      const q = lineSteps(dataRef.current, line)[kk].pos[d.id];
      if (dist(p, [q.x, q.y]) < 0.8) return;
      const dir = Math.round((Math.atan2(p[1] - q.y, p[0] - q.x) * 180) / Math.PI);
      setSteps(s => movePiece(s, kk, d.id, { dir }));
    } else {
      const last = d.pts[d.pts.length - 1];
      if (dist(last, p) < 0.4) return;
      const nd = { ...d, pts: [...d.pts, p] };
      dragRef.current = nd;
      setDraft(nd);
    }
  };

  const onUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    setDraft(null);
    if (!d) return;
    if (d.kind === "bend") {
      // he faces the way the bent run now ends
      setSteps(s => {
        const dir = runEndDir(s, kk + 1, d.piece);
        return dir === null || !s[kk + 1] ? s : movePiece(s, kk + 1, d.piece, { dir });
      });
      return;
    }
    if (d.kind === "piece") return;
    if (d.kind !== "stroke") return;
    let len = 0;
    for (let i = 1; i < d.pts.length; i++) len += dist(d.pts[i - 1], d.pts[i]);
    if (len < 2) return; // a tap, not a stroke
    finishStroke(d);
  };

  function finishStroke(d: Extract<Drag, { kind: "stroke" }>) {
    // a pass always reaches a teammate, in a straight line to where he is when it's played
    let rec: string | null = null;
    if (d.arrow === "pass") {
      const holder = step.ball.holder;
      rec = nearestPiece(visible.filter(x => x.side === "us" && x.id !== holder), stepEnd.pos, d.pts[d.pts.length - 1], REACH);
      if (!rec) { setNotice(t.editor.passNeedsMate); return; }
      setNotice(null);
    }
    // passes fly straight; runs follow the drawn curve, smoothed
    const way: Pt[] = d.arrow === "pass" && rec ? [d.pts[0], [stepEnd.pos[rec].x, stepEnd.pos[rec].y]] : fitStroke(d.pts);
    const curve = spline(way);
    const end = way[way.length - 1];
    const endDir = Math.round(heading(curve[Math.max(0, curve.length - 3)], end));
    commitLine((cur, doc) => {
      // runs in the last step wait for "+ Steg"; a pass makes the step it lands in
      let s = cur.slice();
      const arrow: Arrow = { id: uid(), kind: d.arrow, piece: d.piece, pts: way, ...(d.lob ? { lob: true } : {}) };
      // one movement per player (and one pass) per step: a new stroke replaces the old
      const keep = s[kk].arrows.filter(a => (d.arrow === "pass" ? a.kind !== "pass" : a.piece !== d.piece));
      s[kk] = { ...s[kk], arrows: [...keep, arrow] };

      if (d.arrow === "pass") {
        // the pass is an in-between phase: after the runs of this step, then the next step starts
        if (!s[kk + 1]) s.splice(kk + 1, 0, stepAfter(s, kk, doc.pieces));
        s[kk + 1] = { ...s[kk + 1], ball: { holder: rec, x: end[0], y: end[1] } };
        const passer = s[kk].ball.holder;
        if (passer && !s[kk].arrows.some(a => a.kind !== "pass" && a.piece === passer)) {
          // a passer standing still faces the pass
          s = movePiece(s, kk, passer, { dir: endDir });
        }
      } else if (d.piece) {
        if (s[kk + 1]) s = movePiece(s, kk + 1, d.piece, { x: end[0], y: end[1], dir: endDir }, true);
        if (s[kk + 1] && s[kk].ball.holder === d.piece) {
          // the ball holder dribbles: he still has it next step unless he passes
          if (!s[kk].arrows.some(a => a.kind === "pass")) s[kk + 1] = { ...s[kk + 1], ball: { ...s[kk + 1].ball, holder: d.piece } };
        }
      }
      return s;
    });
  }

  function erase(p: Pt) {
    // nearest arrow first
    let best: string | null = null, bd = 1.8;
    for (const a of step.arrows) {
      for (const q of arrowCurve(a, step, next)) { const dd = dist(p, q); if (dd < bd) { bd = dd; best = a.id; } }
    }
    if (best) {
      commitLine(s => {
        const gone = s[kk].arrows.find(a => a.id === best)!;
        let c = s.map((x, i) => (i === kk ? { ...x, arrows: x.arrows.filter(a => a.id !== best) } : x));
        const nx = c[kk + 1];
        if (nx && gone.kind !== "pass" && gone.piece && c[kk].pos[gone.piece]) {
          // without his run he stands still: back where he was in this step, in the next step and
          // the ones after that were made from it (where he stood still)
          const { x, y, dir } = c[kk].pos[gone.piece];
          c = movePiece(c, kk + 1, gone.piece, { x, y, dir }, true);
        }
        if (nx && gone.kind === "pass") {
          // without the pass the ball stays with the one who had it
          c[kk + 1] = { ...c[kk + 1], ball: { ...c[kk].ball } };
          c[kk] = { ...c[kk], passAt: undefined };
        }
        return c;
      });
      return;
    }
    const id = nearestPiece(visible.filter(x => x.side === "them"), step.pos, p, 2.5);
    if (id) {
      commit(cur => everyStep({ ...cur, pieces: cur.pieces.filter(x => x.id !== id) }, s => {
        const pos = { ...s.pos };
        delete pos[id];
        return { ...s, pos, arrows: s.arrows.filter(a => a.piece !== id), ball: s.ball.holder === id ? { ...s.ball, holder: null } : s.ball };
      }));
    }
  }

  /* ---------- step, piece and variant commands ---------- */
  const addStep = () => {
    // drawing a run already made the next step with everyone at the end of their runs: go there
    if (step.arrows.length && next && !next.arrows.length && !next.text) { setK(kk + 1); return; }
    commitLine((s, doc) => { const c = s.slice(); c.splice(kk + 1, 0, stepAfter(c, kk, doc.pieces)); return c; });
    setK(kk + 1);
  };
  /** An accepted AI proposal: the line from step `base` (its last) on, through the same commit
      and autosave as any edit. false if the line changed since it was asked for. */
  const acceptAi = (base: number, add: Step[]) => {
    // appended after the line's last step: the steps the play has are never replaced
    if (!appendProposal(lineSteps(dataRef.current, line), base, add)) return false;
    stop();
    commit(d => {
      const next = appendProposal(lineSteps(d, line), base, add);
      return next ? writeLine(d, line, next) : d;
    });
    setK(base);
    return true;
  };
  const removeStep = () => {
    if (steps.length < 2) return;
    commitLine(s => {
      return s.filter((_, i) => i !== kk);
    });
    setK(Math.max(0, kk - 1));
  };
  const addOpponent = () => {
    const id = uid();
    commit(cur => everyStep({ ...cur, pieces: [...cur.pieces, { id, side: "them", label: "" }] },
      s => ({ ...s, pos: { ...s.pos, [id]: { x: L / 2 + 8, y: MIDY, dir: 180 } } })));
    setShowThem(true);
  };
  /** This step's "Motståndare automatiskt" / "Placera egna övriga automatiskt". */
  const toggleAuto = (side: "us" | "them") => {
    setNotice(null);
    setSelArrow(null);
    const on = !(side === "them" ? step.autoThem : step.autoUs);
    commitLine((s, d) => setStepAuto(s, d.pieces, kk, side, on));
    // off: their way here is now runs, drawn in the step before
    if (side === "them" && !on) setNotice(t.editor.autoThemOff(kk));
  };
  const setNote = (id: string, text: string) =>
    setSteps(s => s.map((x, i) => (i === kk ? { ...x, notes: { ...x.notes, [id]: text.slice(0, 120) } } : x)));

  const onSpeed = (e: React.MouseEvent<HTMLButtonElement>) => setSpeed(Number(e.currentTarget.dataset.speed));

  /* ---------- share link ---------- */
  const shareUrl = share.token && typeof window !== "undefined" ? `${location.origin}/dela/${share.token}` : "";
  // opening only shows the link, or what a link is: nothing is made public until "Skapa länk"
  const openShare = () => setShare(s => ({ ...s, open: !s.open, copied: false, failed: false }));
  async function createShare() {
    setShare(s => ({ ...s, busy: true, failed: false }));
    const res = await fetch(`/api/plays/${initial.id}/share`, { method: "POST" }).catch(() => null);
    const token = res?.ok ? (await res.json()).token as string : null;
    setShare({ open: true, token, copied: false, busy: false, failed: !token });
  }
  async function stopSharing() {
    setShare(s => ({ ...s, busy: true }));
    const res = await fetch(`/api/plays/${initial.id}/share`, { method: "DELETE" });
    setShare(s => (res.ok ? { open: false, token: null, copied: false, busy: false } : { ...s, busy: false }));
  }
  async function copyRoleLink(e: React.MouseEvent<HTMLButtonElement>) {
    const r = e.currentTarget.dataset.role!; // the piece id: two players can share a position
    try { await navigator.clipboard.writeText(`${shareUrl}?spelare=${encodeURIComponent(r)}`); setShare(s => ({ ...s, copiedRole: r })); } catch { /* ignore */ }
  }
  async function copyShare() {
    try { await navigator.clipboard.writeText(shareUrl); setShare(s => ({ ...s, copied: true })); } catch { /* select it by hand */ }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // text fields keep their own undo; everywhere else Cmd/Ctrl+Z undoes the last change on the board
      const t = e.target as HTMLInputElement | null;
      if (t?.closest?.("input:not([readonly]), textarea")) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.code === "KeyZ" || e.key.toLowerCase() === "z")) { e.preventDefault(); undo(); }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [undo]);

  function open3d() {
    if (anim) setK(anim.from);
    stop();
    // nobody picked: stand in the skates of our ball carrier, else of our first player
    if (!viewer || !pieceById[viewer]) {
      const holder = step.ball.holder && pieceById[step.ball.holder]?.side === "us" ? step.ball.holder : null;
      const first = holder ?? data.pieces.find(p => p.side === "us")?.id ?? data.pieces[0]?.id ?? null;
      if (!first) return;
      setViewer(first);
    }
    setViewMenu(false);
    setShow3d(true);
  }
  const switchMode = (m: Mode) => {
    stop();
    endQuiz();
    setDraft(null);
    dragRef.current = null;
    setShare(s => ({ ...s, open: false }));
    setViewMenu(false);
    setMode(m);
  };

  /* ---------- presentation: the header shrinks to a strip when nobody moves the mouse ---------- */
  const [strip, setStrip] = useState(false);
  useEffect(() => {
    if (!present) return;
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => { setStrip(false); clearTimeout(timer); timer = setTimeout(() => setStrip(true), 3000); };
    wake();
    addEventListener("pointermove", wake);
    addEventListener("focusin", wake);
    return () => { clearTimeout(timer); removeEventListener("pointermove", wake); removeEventListener("focusin", wake); };
  }, [present]);

  /* ---------- presentation: keyboard, clicker and the phone remote ---------- */
  const [remoteCode, setRemoteCode] = useState<string | null>(null);
  // a QR code for the phone: opens the remote for this code directly
  const [remoteQr, setRemoteQr] = useState<string | null>(null);
  useEffect(() => {
    if (!remoteCode) return;
    let alive = true;
    void import("qrcode")
      .then(Q => Q.toString(`${location.origin}/fjarr/${remoteCode}`, { type: "svg", margin: 0, errorCorrectionLevel: "M" }))
      .then(svg => { if (alive) setRemoteQr(svg); })
      .catch(() => {});
    return () => { alive = false; };
  }, [remoteCode]);
  const cmds = useRef<Record<string, (arg?: string) => void>>({});
  useLayoutEffect(() => {
    cmds.current = {
      next: () => { if (!playing && !choice) play(kk, false); },
      prev: () => { stop(); setChoice(null); setK(Math.max(0, kk - 1)); },
      first: () => { stop(); setChoice(null); setLine(null); setK(0); },
      all: () => { setChoice(null); setLine(null); play(0, true, { line: null }); },
      stop: () => stop(),
      pick: (id?: string) => choice?.pick(id === "main" ? null : id ?? null),
    };
  });
  useEffect(() => {
    if (!present) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as Element | null)?.closest?.("input, textarea, select")) return;
      const c = cmds.current;
      if (["ArrowRight", " ", "PageDown", "Enter"].includes(e.key)) { e.preventDefault(); c.next(); }
      else if (["ArrowLeft", "PageUp"].includes(e.key)) { e.preventDefault(); c.prev(); }
      else if (e.key === "Home") c.first();
      else if (e.key === "a") c.all();
      else if (e.key === "f") document.documentElement.requestFullscreen?.().catch(() => {});
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [present]);
  // open a remote session, then poll it for commands from the phone
  useEffect(() => {
    if (!present || !remote) return;
    const controller = new AbortController();
    let stopPoll: (() => void) | undefined;
    let seq = 0;
    void (async () => {
      const res = await fetch("/api/fjarr", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ playId: initial.id }), signal: controller.signal,
      });
      if (!res.ok) return;
      const { code } = await res.json();
      if (controller.signal.aborted) return;
      setRemoteCode(code);
      stopPoll = pollWhileVisible(async signal => {
        const response = await fetch(`/api/fjarr/${code}`, { cache: "no-store", signal });
        if (!response.ok) return;
        const r = await response.json();
        if (signal.aborted || !(r.seq > seq)) return;
        seq = r.seq;
        if (r.cmd) {
          const [command, arg] = String(r.cmd).split(":");
          cmds.current[command]?.(arg);
        }
      }, 600);
    })().catch(() => {});
    return () => { controller.abort(); stopPoll?.(); };
  }, [present, remote, initial.id]);
  // tell the phone what the screen shows
  useEffect(() => {
    if (!present || !remoteCode) return;
    const state: ScreenState = {
      name, k: screenStep, n: steps.length, text: shownStep.text, playing,
      line: variants.length ? lineName(data, line, t.editor.mainLine) : "",
      choice: choice ? choice.options.map(o => ({ id: o.line ?? "main", label: o.badge ? positionName(t, sportOf(data), o.badge) : o.name, badge: o.badge ? positionCode(t, sportOf(data), o.badge) : null })) : null,
      // where everyone stands at the start of the step, for the small rink on the phone
      mini: {
        sport: typeof data.sport === "string" ? data.sport : null,
        p: data.pieces.filter(p => shownStep.pos[p.id] && (showThem || p.side === "us")).map(p => {
          const q = shownStep.pos[p.id];
          return [Math.round(q.x * 10) / 10, Math.round(q.y * 10) / 10, p.side === "us" ? 1 : 0, p.label ? positionCode(t, sportOf(data), p.label) : ""];
        }),
        b: ballPoint(shownStep.ball, shownStep.pos).map(v => Math.round(v * 10) / 10) as Pt,
      },
    };
    let body = JSON.stringify({ state });
    if (body.length > 3800) body = JSON.stringify({ state: { ...state, mini: undefined } }); // the API takes 4000 characters
    const timer = setTimeout(() => {
      fetch(`/api/fjarr/${remoteCode}`, { method: "PUT", headers: { "content-type": "application/json" }, body }).catch(() => {});
    }, 150);
    return () => clearTimeout(timer);
  }, [present, remoteCode, name, screenStep, steps.length, shownStep, playing, choice, line, variants.length, data, t, showThem]);

  /* ---------- render ---------- */
  const lbl = portrait ? "rotate(90)" : undefined;
  const saveText = t.editor.saveState[save];
  const hideArrows = quizAsking; // the arrows would give the answer away
  const trails = useMemo(() => {
    if (hideArrows) return null;
    return shownStep.arrows.map(a => {
      if (a.piece && !showThem && pieceById[a.piece]?.side === "them") return null;
      const pts = arrowCurve(a, shownStep, shownNext);
      const kind = arrowKind(a, shownStep);
      const d = pathD(pts);
      const mine = !roleId || a.piece === roleId || (a.kind === "pass" && (shownStep.ball.holder === roleId || shownNext?.ball.holder === roleId));
      return <path key={a.id} d={d} className={"arrow arrow-" + kind + (a.lob ? " lob" : "") + (mine ? "" : " other")} markerEnd={`url(#ah-${kind})`} />;
    });
  }, [hideArrows, shownStep, shownNext, showThem, pieceById, roleId]);

  let hint: React.ReactNode = present
    ? t.editor.hintPresent
    : mode === "play"
    ? t.board.hintPlay
    : t.editor.tools[tool].hint;
  if (mode === "edit" && line && kk < own) hint = t.editor.hintShared;
  const spaceText = space && !anim && (() => {
    const h = t.editor.spaceHint(ourShare, lookAhead);
    return <>{h.pre}<b className="lg-us">{h.blue}</b>{h.post}</>;
  })();
  if (mode === "play" && spaceText) hint = spaceText;
  if (mode === "play" && lanes && !anim) {
    const h = t.editor.lanesHint(laneCount("open"), laneCount("risky"), laneCount("closed"));
    hint = step.ball.holder
      ? <>{h.pre}<b className="lg-open">{h.open}</b>, <b className="lg-risky">{h.risky}</b>, <b className="lg-closed">{h.closed}</b></>
      : t.editor.noBall;
  }

  // the suggestions and why, in words (a hover title never shows on touch)
  const suggestLine = suggest && !quizAsking && (holderShown || !step.ball.holder) && (
    <p className="hint cap-hint sug-hint">
      <span><b>{t.editor.suggestLabel}</b> {!step.ball.holder ? t.editor.noBall : suggestText.length ? suggestText.join(" · ") : t.editor.suggestNone}</span>
    </p>
  );

  // the same in words and numbers: how near the nearest opponent gets
  const keepLine = keep && !quiz && (
    <p className="hint cap-hint keep-hint">
      <span><b>{keepInfo ? t.editor.keepLabel(labelOf(keepInfo.holder)) : t.editor.keep + ":"}</b>{" "}
        {keepInfo ? keepInfo.points.map(p => (
          <span key={p.ahead} className={"keep-chip keep-" + p.state}>{t.editor.keepAt(p.ahead, p.nearest)} <i>{t.editor.keepState[p.state]}</i></span>
        )) : t.editor.noBall}
      </span>
    </p>
  );

  const quizBox = quiz ? (
    <div className={"quiz" + (quiz.feedback ? (quiz.feedback.ok ? " ok" : " wrong") : "")} role="status" aria-live="polite">
      {quiz.done ? <>
        <b>{t.editor.quizDone(quiz.score, quiz.asked)}</b>
        <button className="btn" type="button" onClick={startQuiz}>{t.editor.quizAgain}</button>
        <button className="btn ghost" type="button" onClick={endQuiz}>{t.editor.quizEnd}</button>
      </> : quiz.feedback ? (
        <b>{quiz.feedback.ok ? t.editor.quizRight : t.editor.quizWrong(quiz.feedback.right.map(labelOf).join(t.editor.quizOr))}</b>
      ) : quiz.q ? (
        <span><b>{t.editor.quizQuestion(quiz.asked + 1)}</b> {t.editor.quizAsk(nameOf(quiz.q.passer))}</span>
      ) : <span>{t.editor.quizPlaying}</span>}
      {!quiz.done && <>{quiz.asked > 0 && <span className="quiz-score">{quiz.score}/{quiz.asked}</span>}
        <button className="btn ghost" type="button" onClick={endQuiz}>{t.editor.quizEnd}</button></>}
    </div>
  ) : null;

  // passes left pointing at their own passer after an earlier step changed who has the ball
  const selfBad = mode === "edit" ? selfPasses(steps) : [];

  // playback on the navy bar: pink "Spela steg" in play mode; in edit mode "+ Steg" is the pink one
  const playButtons = (
    <div className="bar play-bar">
      <button className="btn light icon-only" type="button" onClick={() => { stop(); setK(Math.max(0, kk - 1)); }} disabled={(kk === 0 && !playing) || !!quiz} aria-label={t.common.prevStep}><Icon name="left" /></button>
      <button className={"btn" + (mode === "edit" ? " light" : "")} type="button" id="playstep" onClick={() => (playing ? stop() : play(kk, false))} disabled={(!playing && !next && choicesAt(data, line, kk).length < 2) || !!quiz}>
        <Icon name={playing ? "pause" : "play"} />{playing ? t.common.pause : t.common.playStep}
      </button>
      <button className="btn light icon-only" type="button" onClick={() => { stop(); setK(Math.min(steps.length - 1, kk + 1)); }} disabled={(!next && !playing) || !!quiz} aria-label={t.common.nextStep}><Icon name="right" /></button>
      {mode === "play" && (
        <button className="btn light play-all" type="button" onClick={() => { setLine(null); play(0, true, { line: null }); }} disabled={playing || !!quiz || data.steps.length < 2} aria-label={t.common.playAll}>
          <Icon name="playall" /><span className="btn-text">{t.common.playAll}</span>
        </button>
      )}
    </div>
  );

  /* ---------- "Visning": how the board is shown (both modes), what the play is drawn on (edit),
     and the play as a video or on the TV (play) ---------- */
  /* ---------- Premium: a locked feature links to what it is (the demo: to getting Lovtac) ---------- */
  const upsell = {
    href: demo ? GET_URL : "/premium",
    note: t.premium.locked,
    aria: t.premium.lockedAria,
    // leaving the editor saves first (the demo too)
    onClick: leave,
  };
  const lockedCheck = (label: string) => (
    <Link className="vm-check locked" href={upsell.href} onClick={leave} aria-label={t.premium.lockedAria(label)}>
      <span className="lock-box" aria-hidden="true"><LockIcon /></span>
      <span>{label}<small>{t.premium.locked} · {t.premium.price}</small></span>
    </Link>
  );
  const viewPanel = viewMenu && (
    <div id="view-menu" className="view-menu" role="dialog" aria-label={t.board.view} ref={viewRef}>
      <h2 className="vm-h">{t.board.view}</h2>
      <div className="vm-group">
        <span className="vm-lbl" id="vm-tempo">{t.editor.tempo}</span>
        <div className="seg" role="group" aria-labelledby="vm-tempo">
          {[0.5, 0.75, 1, 1.5, 2].map(v => (
            <button key={v} type="button" aria-pressed={speed === v} data-speed={v} onClick={onSpeed}>{t.editor.speed(v)}</button>
          ))}
        </div>
      </div>
      {mode === "play" && (
        <div className="vm-group">
          <span className="vm-lbl" id="vm-size">{t.editor.playerSize}</span>
          <div className="seg" role="group" aria-labelledby="vm-size">
            {([[1, "normal"], [1.25, "bigger"], [1.5, "biggest"]] as const).map(([v, s]) => (
              <button key={v} type="button" aria-pressed={bigness === v} onClick={() => pickSize(v)}>{t.editor.sizes[s]}</button>
            ))}
          </div>
        </div>
      )}
      <div className="vm-checks">
        <label className="vm-check"><input type="checkbox" checked={showThem} onChange={() => setShowThem(v => !v)} /><span>{t.editor.showOpponents}</span></label>
        {mode === "play" && (
          premium ? <label className="vm-check"><input type="checkbox" checked={lanes} onChange={() => setLanes(v => !v)} /><span>{t.editor.lanes}<small>{t.editor.lanesNote}</small></span></label>
            : lockedCheck(t.editor.lanes)
        )}
        {premium ? <label className="vm-check"><input type="checkbox" checked={space} onChange={() => setSpace(v => !v)} /><span>{t.editor.space}<small>{t.editor.spaceNote}</small></span></label>
          : lockedCheck(t.editor.space)}
        {space && (
          <div className="seg vm-ahead" role="group" aria-label={t.editor.aheadAria}>
            {AHEAD.map(v => (
              <button key={v} type="button" aria-pressed={ahead === v} onClick={() => setAhead(v)}>{t.editor.ahead(v)}</button>
            ))}
          </div>
        )}
        {premium ? <label className="vm-check"><input type="checkbox" checked={suggest} onChange={() => setSuggest(v => !v)} /><span>{t.editor.suggest}<small>{t.editor.suggestNote}</small></span></label>
          : lockedCheck(t.editor.suggest)}
        {premium ? <label className="vm-check"><input type="checkbox" checked={keep} onChange={() => setKeep(v => !v)} /><span>{t.editor.keep}<small>{t.editor.keepNote}</small></span></label>
          : lockedCheck(t.editor.keep)}
      </div>
      {mode === "edit" && <>
        <hr className="vm-sep" />
        <span className="vm-lbl">{t.editor.pitch}</span>
        <button className="tg" type="button" onClick={addOpponent} disabled={playing}>{t.editor.addOpponent}</button>
        {sport.zone && zone !== null && (
          <div className="more-row">
            <span className="more-lbl">{t.editor.zone}</span>
            <input type="range" min={sport.zone.min} max={sport.zone.max} step={0.5} value={zone} disabled={playing}
              onPointerDown={snapshot} onKeyDown={snapshot} onChange={e => setData(d => ({ ...d, zone: Number(e.target.value) }))}
              aria-label={t.editor.zoneAria} />
            <span className="more-note">{t.editor.zoneNote(zone)}</span>
          </div>
        )}
      </>}
      {mode === "play" && !present && <>
        <hr className="vm-sep" />
        <div className="vm-items">
          {premium ? <button className="vm-item" type="button" onClick={() => { stop(); setVideo(true); setViewMenu(false); }}><Icon name="video" />{t.editor.exportVideo}</button>
            : <Locked kind="opt" label={t.editor.exportVideo} {...upsell} />}
          {/* the demo's plays are in this browser only: presenting needs an account */}
          {demo ? <Locked kind="opt" label={t.editor.present} onClick={leave} />
            : (!readOnly || (offline && me?.role === "admin")) && (premium ? <Link className="vm-item" href={`/presentera/${initial.id}`} onClick={leave}><Icon name="tv" />{t.editor.present}</Link>
              : <Locked kind="opt" label={t.editor.present} {...upsell} />)}
        </div>
      </>}
    </div>
  );
  const viewButton = (
    <div className="view-wrap">
      <button ref={viewBtn} type="button" className={"btn light view-btn" + ((mode === "play" && lanes) || space || suggest || keep ? " on" : "")} aria-expanded={viewMenu} aria-haspopup="dialog" aria-controls="view-menu"
        onClick={() => setViewMenu(v => !v)} disabled={!!quiz}>
        <Icon name="eye" />{t.board.view}<Icon name={viewMenu ? "down" : "up"} size={18} className="view-chev" />
      </button>
      {viewPanel}
    </div>
  );
  const backText = demo ? t.board.back.demo : me?.role === "team" ? t.board.back.team : t.board.back.mine;
  const backHref = demo ? "/demo" : "/";

  /* ---------- comments (logged-in viewers; never on a shared link, on the big screen or offline) ---------- */
  const comments = me && !shared && !present && !offline && (
    <Comments
      playId={initial.id}
      team={me.role === "team"}
      at={{ step: kk, line, count: steps.length }}
      lineLabel={id => data.variants?.find(v => v.id === id)?.name ?? null}
      onJump={(s, ln) => {
        stop(); setChoice(null);
        const l = ln && data.variants?.some(v => v.id === ln) ? ln : null;
        setLine(l);
        setK(clamp(s, 0, lineSteps(data, l).length - 1));
      }}
    />
  );

  return (
    <main className={"wrap editor" + (present ? " present" : "") + (mode === "edit" ? " editing" : "") + (demo ? " demo" : "") + " bare"}>
      {demo && <DemoBanner daysLeft={demo.daysLeft} />}
      {save === "conflict" && (
        <div className="update conflict" role="alert">
          <span>{t.editor.conflict}</span>
          <button type="button" className="update-go" onClick={() => { void saveNow(true); }}>{t.editor.saveMine}</button>
          <button type="button" className="update-alt" onClick={() => { acked.current = shown.current; location.reload(); }}>{t.editor.fetchOther}</button>
        </div>
      )}
      {save === "error" && (
        <div className="update conflict" role="alert">
          <span>{t.editor.saveError}</span>
          <button type="button" className="update-go" onClick={() => { void saveNow(); }}>{t.common.retry}</button>
        </div>
      )}
      {save === "tooBig" && <div className="update conflict" role="alert"><span>{t.editor.saveTooBig}</span></div>}
      <header className={"top" + (present && strip ? " strip" : "")}>
        {/* phone: the way back is a square at the start of the button row; the title goes under it */}
        {!present && !shared && <Link className="btn ghost icon-only back-sq" href={backHref} onClick={leave} aria-label={backText}><Icon name="left" /></Link>}
        <div className="title">
          {/* presentation: one way out, "Avsluta presentation" in the bar */}
          {present ? null
            : shared ? <span className="kicker">{roleId ? t.editor.yourRole(posName(rolePiece(data.pieces, role)!.label)) : club ? t.editor.sharedBy(club) : t.editor.shared}</span>
            : <Link className="back" href={backHref} onClick={leave}><Icon name="left" size={18} />{backText}</Link>}
          <input className="name" value={name} onChange={e => setName(e.target.value)} aria-label={t.editor.playNameAria} maxLength={80} readOnly={readOnly || mode === "play"} />
        </div>
        {present && (
          <div className="present-bar">
            {remote && (remoteCode ? (
              <div className="present-remote">
                {remoteQr && <div className="present-qr" role="img" aria-label={t.editor.remoteQrAlt} dangerouslySetInnerHTML={{ __html: remoteQr }} />}
                <span className="present-code">
                  <span>{t.editor.remoteHint(typeof window !== "undefined" ? location.host : "")}</span>
                  <b>{remoteCode}</b>
                </span>
              </div>
            ) : <span className="present-code">{t.editor.remoteConnecting}</span>)}
            <button className="btn ghost" type="button" onClick={() => document.documentElement.requestFullscreen?.().catch(() => {})}>{t.editor.fullscreen}</button>
            <Link className="btn ghost" href={`/spel/${initial.id}`} onClick={e => { if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); leave(e); }}>{t.editor.endPresentationShort}</Link>
          </div>
        )}
        {comments && readOnly && <div className="bar">{comments}</div>}
        {!readOnly && (
          <div className="bar">
            {comments}
            {!phone && (
              <div className="seg modes" role="group" aria-label={t.editor.mode}>
                <button type="button" aria-pressed={mode === "play"} onClick={() => switchMode("play")}><Icon name="play" size={18} />{t.editor.modePlay}</button>
                <button type="button" aria-pressed={mode === "edit"} onClick={() => switchMode("edit")}><Icon name="pencil" size={18} />{t.editor.modeEdit}</button>
              </div>
            )}
            {demo ? <>
              <Locked label={t.comments.title} onClick={leave} />
              <Locked label={t.board.shareButton} onClick={leave} />
            </> : (
              <button ref={shareBtn} className="btn ghost share-btn" type="button" onClick={openShare} aria-expanded={share.open} aria-haspopup="dialog" aria-label={t.board.shareButton}>
                <Icon name="link" /><span className="btn-text">{t.board.shareButton}</span>
              </button>
            )}
          </div>
        )}
        {share.open && (
          <div className="share" role="dialog" aria-label={t.editor.shareDialog} ref={shareRef}>
            {!share.token ? <>
              {/* nothing is public yet: say what a link does, and make it only when asked */}
              <h2 className="share-h">{t.board.shareButton}</h2>
              <p>{t.board.shareIntro}</p>
              {share.failed && <p className="msg" role="status">{t.editor.shareFailed}</p>}
              <button className="btn" type="button" onClick={createShare} disabled={share.busy}><Icon name="link" />{t.board.shareCreate}</button>
            </> : <>
              <p>{t.editor.shareInfo}</p>
              <div className="share-row">
                <input readOnly value={shareUrl} onFocus={e => e.currentTarget.select()} aria-label={t.editor.shareLink} />
                <button className="btn" type="button" onClick={copyShare}>{share.copied ? t.common.copied : t.common.copy}</button>
              </div>
              <details className="adv">
                <summary>{t.editor.roleLinkTitle}</summary>
                <p>{t.editor.roleLinkInfo}</p>
                <div className="role-links">
                  {data.pieces.filter(p => p.side === "us" && p.label).map(p => (
                    <button key={p.id} type="button" className="tg" data-role={p.id} onClick={copyRoleLink}>
                      {share.copiedRole === p.id ? t.common.copied : positionCode(t, sport, p.label)}
                    </button>
                  ))}
                </div>
              </details>
              <button className="tg" type="button" onClick={stopSharing} disabled={share.busy}>{t.editor.stopSharing}</button>
            </>}
          </div>
        )}
      </header>
      {unknownSport && (
        <p className="sport-unknown" role="note">{t.editor.unknownSport}</p>
      )}

      <figure className="rink">
        {mode === "edit" && <span className="edit-flag" aria-hidden="true">{t.editor.editFlag}</span>}
        <svg
          ref={svgRef}
          id="field"
          viewBox={portrait ? `-3 -4 ${W + 6} ${L + 8}` : `-4 -3 ${L + 8} ${W + 6}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          role="img"
          aria-label={t.editor.rinkAria}
        >
          <defs>
            <clipPath id="rink-clip"><rect x={0} y={0} width={L} height={W} /></clipPath>
            {(["run", "drib", "pass"] as const).map(kind => (
              <marker key={kind} id={"ah-" + kind} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="2.8" markerHeight="2.8" markerUnits="userSpaceOnUse" orient="auto">
                <path d="M0 0 L10 5 L0 10 Z" className={"ah ah-" + kind} />
              </marker>
            ))}
            <marker id="ah-sug" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="2.4" markerHeight="2.4" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0 0 L10 5 L0 10 Z" className="ah ah-sug" />
            </marker>
          </defs>
          <g ref={worldRef} transform={portrait ? `matrix(0 -1 1 0 0 ${L})` : undefined}>
            <Rink portrait={portrait} sport={sport} zone={zone} />

            {mode === "play" && !quiz && viewer && frame.pos[viewer] && (() => {
              // what he sees: clear in front (±55°), out of the corner of the eye (±100°)
              const p = frame.pos[viewer];
              const wedge = (half: number) => {
                const a = ((p.dir - half) * Math.PI) / 180, b = ((p.dir + half) * Math.PI) / 180, r = 140;
                return `M${p.x} ${p.y} L${p.x + r * Math.cos(a)} ${p.y + r * Math.sin(a)} A${r} ${r} 0 ${half > 90 ? 1 : 0} 1 ${p.x + r * Math.cos(b)} ${p.y + r * Math.sin(b)} Z`;
              };
              return (
                <g clipPath="url(#rink-clip)" className="cone">
                  <path d={wedge(100)} className="cone-side" />
                  <path d={wedge(55)} className="cone-main" />
                </g>
              );
            })()}

            {spaceImg && (
              <image href={spaceImg.href} x={0} y={0} width={spaceImg.w} height={spaceImg.h} preserveAspectRatio="none" className="space-map" clipPath="url(#rink-clip)" />
            )}
            {/* looking ahead: faint marks where everyone will be, so the map can be read */}
            {spaceImg && lookAhead > 0 && aheadPos && (
              <g className="ahead">
                {visible.map(pc => aheadPos[pc.id] && (
                  <circle key={pc.id} className={"ahead-" + pc.side} cx={aheadPos[pc.id].x} cy={aheadPos[pc.id].y} r={0.8} />
                ))}
              </g>
            )}

            {laneList.length > 0 && (
              <g className="lanes">
                {laneList.map(l => {
                  const b = ballPoint(step.ball, step.pos);
                  return <line key={l.id} x1={b[0]} y1={b[1]} x2={l.to[0]} y2={l.to[1]} className={"lane-" + l.status} />;
                })}
              </g>
            )}

            {keepInfo && (
              <g className="keep">
                <polyline className="keep-path" points={keepInfo.path.map(p => p[0].toFixed(2) + "," + p[1].toFixed(2)).join(" ")} />
                {keepInfo.points.map(p => (
                  <g key={p.ahead} className={"keep-" + p.state}>
                    {showThem && p.chasers.map(c => <circle key={c.id} className="keep-opp" cx={c.at[0]} cy={c.at[1]} r={1} opacity={p.ahead === 1 ? 0.55 : 1} />)}
                    <circle className="keep-me" cx={p.at[0]} cy={p.at[1]} r={1.3} />
                    <text className="keep-t" x={p.at[0]} y={p.at[1] + 0.5}>{p.ahead}</text>
                  </g>
                ))}
              </g>
            )}

            {suggestions.length > 0 && (
              <g className="sug">
                {suggestions.map((sg, i) => {
                  const b = frame.ball;
                  const len = dist(b, sg.to);
                  // stop short of the receiver, and put the rank on the line just before him
                  const u = Math.max(0, (len - 2.2) / len), ub = Math.max(0, (len - 4.6) / len);
                  const e: Pt = [b[0] + (sg.to[0] - b[0]) * u, b[1] + (sg.to[1] - b[1]) * u];
                  const m: Pt = [b[0] + (sg.to[0] - b[0]) * ub, b[1] + (sg.to[1] - b[1]) * ub];
                  return (
                    <g key={sg.id} className={"sug-" + (i + 1)}>
                      <line x1={b[0]} y1={b[1]} x2={e[0]} y2={e[1]} className="sug-line" markerEnd="url(#ah-sug)" />
                      <g transform={`translate(${m[0].toFixed(2)} ${m[1].toFixed(2)})`} className="sug-badge">
                        <title>{suggestText[i]}</title>
                        <circle r={1.05} />
                        <text dy="0.36em" transform={lbl}>{i + 1}</text>
                      </g>
                    </g>
                  );
                })}
              </g>
            )}

            {!hideArrows && (
              <g className={anim ? "trails playing" : "trails"}>
                {trails}
                {draft?.kind === "stroke" && draft.pts.length > 1 && (() => {
                  // show the raw finger trace faintly and what it snaps to
                  const way = draft.arrow === "pass" ? [draft.pts[0], draft.pts[draft.pts.length - 1]] : fitStroke(draft.pts);
                  const snapped = draft.lob ? lobArc(way[0], way[1]) : spline(way);
                  return (
                    <>
                      <path d={pathD(draft.pts)} className="arrow trace" />
                      <path d={pathD(snapped)} className={"arrow draft arrow-" + draft.arrow + (draft.lob ? " lob" : "")} markerEnd={`url(#ah-${draft.arrow})`} />
                    </>
                  );
                })()}
              </g>
            )}

            <g className="players">
              {visible.map(pc => {
                const p = frame.pos[pc.id];
                if (!p) return null;
                const key = shownStep.ball.holder === pc.id;
                const fb = quiz?.feedback;
                const mark = fb ? (fb.right.includes(pc.id) ? " quiz-right" : fb.tapped === pc.id ? " quiz-wrong" : "") : "";
                return (
                  <g key={pc.id} transform={`translate(${p.x.toFixed(2)} ${p.y.toFixed(2)})` + (mode === "play" && bigness !== 1 ? ` scale(${bigness})` : "")}>
                    <path className={"nose nose-" + pc.side} d="M1.15 -0.75 L2.05 0 L1.15 0.75 Z" transform={`rotate(${p.dir.toFixed(1)})`} />
                    <circle className={(pc.side === "us" ? "p-us" : "p-them") + (key ? " key" : "") + (mode === "play" && !quiz && viewer === pc.id ? " viewer" : "") + (roleId === pc.id ? " role" : "") + (mode === "edit" && sel === pc.id ? " selected" : "") + mark} r={pc.side === "us" ? 1.4 : 1.2} />
                    {pc.label && <text className="p-lbl" dy="0.345em" transform={lbl} style={positionCode(t, sport, pc.label).length > 1 ? { fontSize: "1px" } : undefined}>{positionCode(t, sport, pc.label)}</text>}
                  </g>
                );
              })}
            </g>
            {!!frame.lift && <circle className="ball-shadow" cx={frame.ball[0]} cy={frame.ball[1]} r={0.5} />}
            <circle className="ball" cx={frame.ball[0]} cy={frame.ball[1] - (frame.arc ?? 0)} r={0.6 * (1 + 0.8 * (frame.lift ?? 0))} />
            {ghostBall && !hideArrows && <circle className="ball ghost" cx={ghostBall[0]} cy={ghostBall[1]} r={0.6} />}
            {!hideArrows && handles.map((h, i) => <circle key={i} className="bend" cx={h[0]} cy={h[1]} r={0.7} />)}
          </g>
        </svg>
      </figure>

      {/* no side panel in play mode: the rink gets the room. Edit mode has its tools in a rail left
          of the rink on wide landscape screens (a row above it otherwise), with Ångra and whether it
          is saved at the end, so the header never shifts. Both modes have a caption under the rink
          and the step bar at the bottom. */}
      {mode === "edit" && (
        <nav className="tools-bar" aria-label={t.editor.toolsTitle}>
          <span className="tools-h">{t.editor.toolsTitle}</span>
          <div className="tools-list">
            {TOOL_IDS.map(id => (
              <button key={id} type="button" aria-pressed={tool === id} className={"tool tool-" + id} onClick={() => { setTool(id); setNotice(null); }} disabled={playing}>
                <Icon name={id} />{t.editor.tools[id].label}
              </button>
            ))}
          </div>
          {/* this step's automatic placement: each step is turned on by itself (not step 1, the start) */}
          <div className="tools-auto" role="group" aria-label={t.editor.autoStep(kk + 1)}>
            <button className="tg" type="button" aria-pressed={step.autoThem === true} onClick={() => toggleAuto("them")}
              disabled={playing || kk === 0 || (!!line && kk < own)} title={kk === 0 ? t.editor.autoFirst : t.editor.autoThemNote}>{t.editor.autoThem}</button>
            <button className="tg" type="button" aria-pressed={step.autoUs === true} onClick={() => toggleAuto("us")}
              disabled={playing || kk === 0 || (!!line && kk < own)} title={kk === 0 ? t.editor.autoFirst : t.editor.autoUsNote}>{t.editor.autoUs}</button>
          </div>
          <span className="tools-end">
            <button className="btn ghost" type="button" onClick={undo} disabled={!past.length || playing}><Icon name="undo" />{t.editor.undo}</button>
            <span className={"save " + save} role="status">{save === "saved" && <Icon name="check" size={18} />}{saveText}</span>
          </span>
        </nav>
      )}

      <div className="play-caption" aria-live="polite">
        {quizBox ?? (mode === "edit" ? <>
          {/* what the tool does, always on screen (a tooltip never shows on touch) */}
          {line && kk < own
            ? <p className="hint cap-hint"><Icon name="info" size={18} /><span>{hint}</span></p>
            : <p className="hint cap-hint tool-hint"><Icon name={tool} /><span><b>{t.editor.tools[tool].label}.</b> {hint}</span></p>}
          {spaceText && <p className="hint cap-hint"><span>{spaceText}</span></p>}
          {!anim && suggestLine}
          {keepLine}
          <div className="cap-fields">
            <label className="cap-field cap-step">
              <span className="cap-lbl">{t.board.stepTextLabel(kk + 1, steps.length)}</span>
              <input
                className="field step-text"
                placeholder={t.editor.stepPlaceholder}
                value={shownStep.text}
                onFocus={snapshot}
                onChange={e => setSteps(s => s.map((x, i) => (i === kk ? { ...x, text: e.target.value.slice(0, 140) } : x)))}
                disabled={playing}
              />
            </label>
            {sel && pieceById[sel]?.side === "us" && (
              <label className="cap-field cap-task">
                <span className="cap-lbl">{t.editor.taskFor(labelOf(sel))}</span>
                <input
                  className="field"
                  value={step.notes?.[sel] ?? ""}
                  placeholder={taskFor(sel, { ...step, notes: {} }, next, data.pieces, t, sport).text}
                  onFocus={snapshot}
                  onChange={e => setNote(sel, e.target.value)}
                  disabled={playing}
                />
              </label>
            )}
          </div>
          {notice && <p className="hint notice" role="status">{notice}</p>}
          {selfBad.length > 0 && (
            <p className="hint notice" role="status">
              {t.editor.selfPass(selfBad.map(i => i + 1).join(", "))}
            </p>
          )}
        </> : <>
          <p className="cap-line">
            <span className="cap-k">{t.editor.stepHeading((anim ? anim.from : kk) + 1, steps.length)}</span>
            {!hideArrows && shownStep.text && <span className="cap-text">{shownStep.text}</span>}
          </p>
          {viewer && pieceById[viewer]?.side === "us" && (
            <span className={"task" + (roleId === viewer ? " mine" : "")}>
              <b>{roleId === viewer ? t.editor.yourTask : t.editor.taskFor(labelOf(viewer))}:</b> {taskFor(viewer, shownStep, shownNext, data.pieces, t, sport).text}
            </span>
          )}
          {viewer && pieceById[viewer] && premium && !anim && (
            <button className="tg" type="button" onClick={open3d}><Icon name="cube" size={16} />{t.editor.see3d}</button>
          )}
          {/* the lanes/space legend shows on the TV too; the generic hints do not */}
          {!anim && ((lanes || space) || (!present && !viewer)) && <p className="hint cap-hint"><Icon name="info" size={18} /><span>{hint}</span></p>}
          {!anim && suggestLine}
          {keepLine}
          {/* one tap: what if the ball holder keeps it (Premium; also under Visning) */}
          {premium && !quiz && !present && (
            <button className="tg" type="button" aria-pressed={keep} onClick={() => setKeep(v => !v)}>{t.editor.keep}</button>
          )}
        </>)}
      </div>

      <nav className={"steps-bar" + (mode === "play" ? " playing-bar" : "")} aria-label={t.editor.stepsNav}>
        {playButtons}
        <div className="dots">
          {steps.map((s, i) => {
            const pass = s.arrows.find(a => a.kind === "pass");
            return (
              // a step that ends in a pass is drawn as a ball instead of a square
              <button key={s.id} type="button" className={(i === (anim ? anim.from : kk) ? "cur" : i < kk ? "done" : "") + (pass ? " pass" : "")} onClick={() => { stop(); setK(i); }} aria-label={t.editor.stepAriaN(i + 1, pass ? (pass.lob ? "lob" : "pass") : null)} title={pass ? t.editor.stepAriaN(i + 1, pass.lob ? "lob" : "pass") : undefined} aria-current={i === kk ? "step" : undefined} disabled={!!quiz}>
                {i + 1}
              </button>
            );
          })}
        </div>
        <div className="bar-right">
          {mode === "play" ? <>
            <button className="btn light" type="button" aria-pressed={!!quiz} onClick={() => (quiz ? endQuiz() : (setViewMenu(false), startQuiz()))} disabled={data.steps.length < 2}>
              <Icon name="quiz" />{t.editor.quiz}
            </button>
            {premium ? <button className="btn light" type="button" onClick={open3d} disabled={!!quiz} aria-label={t.editor.see3d}><Icon name="cube" />{t.board.threeD}</button>
              : <Locked label={t.board.threeD} {...upsell} />}
            {viewButton}
          </> : <>
            {viewButton}
            {ai && !demo && (
              <button className="btn light" type="button" onClick={() => { stop(); setAiOpen(true); }} disabled={playing}>{t.ai.button}</button>
            )}
            <button className="btn light step-rm" type="button" onClick={() => setAskRemove(true)} disabled={playing || steps.length < 2 || kk !== steps.length - 1 || (line !== null && kk <= own)} aria-label={t.editor.removeLast} title={t.editor.removeLastTitle}>
              <Icon name="trash" /><span className="btn-text">{t.editor.removeLast}</span>
            </button>
            <button className="btn" type="button" onClick={addStep} disabled={playing || (line !== null && kk < own)} aria-label={t.editor.addStepAria}>
              <Icon name="plus" />{t.board.stepButton}
            </button>
          </>}
        </div>
      </nav>

      {askRemove && (
        <div className="pop" role="dialog" aria-modal="true" aria-labelledby="rm-h" onKeyDown={e => { if (e.key === "Escape") setAskRemove(false); }}
          onClick={e => { if (e.target === e.currentTarget) setAskRemove(false); }}>
          <div className="pop-card">
            <p className="pop-k">{t.editor.stepHeading(steps.length, steps.length)}</p>
            <h2 id="rm-h">{t.editor.askRemove}</h2>            <div className="pop-yn">
              <button className="btn" type="button" onClick={() => { setAskRemove(false); removeStep(); }}>{t.common.yes}</button>
              <button className="btn ghost" type="button" onClick={() => setAskRemove(false)} autoFocus>{t.common.no}</button>
            </div>
          </div>
        </div>
      )}

      {choice && (
        <div className="pop" role="dialog" aria-modal="true" aria-labelledby="pop-h">
          <div className="pop-card">
            <p className="pop-k">{choice.sub}</p>
            <h2 id="pop-h">{t.editor.whoGetsBall}</h2>
            <div className="pop-opts">
              {choice.options.map(o => (
                <button key={o.line ?? "main"} type="button" onClick={() => choice.pick(o.line)} autoFocus={o === choice.options[0]}>
                  {o.badge && <span className="badge">{positionCode(t, sport, o.badge)}</span>}
                  {o.badge ? posName(o.badge) : o.name}
                  {o.badge && <span className="pop-line">{o.name}</span>}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {aiOpen && (
        <AiCoach open={{ playId: initial.id, name, pieces: data.pieces, steps, ...(data.sport !== undefined ? { sport: data.sport } : {}) }}
          onClose={() => setAiOpen(false)} onAccept={acceptAi} onLeave={leave} />
      )}

      {video && <VideoExport name={name} pieces={data.pieces} steps={steps} sport={sport} zone={zone ?? undefined} showThem={showThem} onClose={() => setVideo(false)} />}

      {show3d && viewer && pieceById[viewer] && (
        <View3D
          sport={sport}
          pieces={data.pieces}
          step={step}
          viewer={viewer}
          k={kk}
          count={steps.length}
          steps={steps}
          speed={speed}
          onStep={i => setK(clamp(i, 0, steps.length - 1))}
          onViewer={setViewer}
          onClose={() => setShow3d(false)}
        />
      )}
    </main>
  );
}
