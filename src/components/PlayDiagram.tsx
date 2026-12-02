"use client";
/* A play drawn the way the board draws it (same rink, pieces, arrows and classes), but still
   and without any editing: for the start page, the empty playbook and the demo. `frame`
   overrides where everyone is (playback); `arrows` picks which steps' arrows are drawn. */
import { useId } from "react";
import Rink from "./Rink";
import { arrowCurve, arrowKind, stillFrame, type Frame } from "@/lib/play";
import { pathD } from "@/lib/geom";
import { positionCode, sportOf } from "@/lib/sports";
import { useT } from "@/lib/i18n/client";
import type { PlayData } from "@/lib/types";

export default function PlayDiagram({ data, step = 0, frame, arrows = "step", portrait = false, big = 1, marks, hideThem = false, faint = false, label, className, children }: {
  data: PlayData;
  step?: number;
  frame?: Frame;
  /** "step": the arrows of `step`; "all": every step's arrows at once; a list: those steps'; "none". */
  arrows?: "step" | "all" | "none" | number[];
  portrait?: boolean;
  /** Piece size, as the board's player size setting. */
  big?: number;
  /** Extra classes per piece id (e.g. "quiz-right", "selected"). */
  marks?: Record<string, string>;
  hideThem?: boolean;
  faint?: boolean;
  /** What the picture shows (role="img"); without it the drawing is decorative. */
  label?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const t = useT();
  const uid = useId().replace(/:/g, "");
  const sport = sportOf(data);
  const L = sport.length, W = sport.width;
  const steps = data.steps;
  const s = steps[Math.min(step, steps.length - 1)];
  const f = frame ?? stillFrame(s);
  const shownSteps = arrows === "all" ? steps.map((_, i) => i) : arrows === "step" ? [step] : arrows === "none" ? [] : arrows;
  const them = new Set(data.pieces.filter(p => p.side === "them").map(p => p.id));
  const holder = s.ball.holder;
  const lbl = portrait ? "rotate(90)" : undefined;
  return (
    <svg className={"diagram" + (className ? " " + className : "")} viewBox={portrait ? `-3 -4 ${W + 6} ${L + 8}` : `-4 -3 ${L + 8} ${W + 6}`}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <defs>
        {(["run", "drib", "pass"] as const).map(kind => (
          <marker key={kind} id={`${uid}-${kind}`} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="2.8" markerHeight="2.8" markerUnits="userSpaceOnUse" orient="auto">
            <path d="M0 0 L10 5 L0 10 Z" className={"ah ah-" + kind} />
          </marker>
        ))}
      </defs>
      <g transform={portrait ? `matrix(0 -1 1 0 0 ${L})` : undefined} opacity={faint ? 0.22 : undefined}>
        <Rink portrait={portrait} sport={sport} zone={null} />
        <g className={frame ? "trails playing" : "trails"}>
          {shownSteps.flatMap(k => (steps[k]?.arrows ?? []).filter(a => !(hideThem && a.piece && them.has(a.piece))).map(a => {
            const kind = arrowKind(a, steps[k]);
            return <path key={k + a.id} d={pathD(arrowCurve(a, steps[k], steps[k + 1]))} className={"arrow arrow-" + kind + (a.lob ? " lob" : "")} markerEnd={`url(#${uid}-${kind})`} />;
          }))}
        </g>
        {children}
        <g className="players">
          {data.pieces.filter(pc => !(hideThem && pc.side === "them")).map(pc => {
            const p = f.pos[pc.id];
            if (!p) return null;
            const code = pc.label ? positionCode(t, sport, pc.label) : "";
            return (
              <g key={pc.id} transform={`translate(${p.x.toFixed(2)} ${p.y.toFixed(2)})` + (big !== 1 ? ` scale(${big})` : "")}>
                <path className={"nose nose-" + pc.side} d="M1.15 -0.75 L2.05 0 L1.15 0.75 Z" transform={`rotate(${p.dir.toFixed(1)})`} />
                <circle className={(pc.side === "us" ? "p-us" : "p-them") + (holder === pc.id ? " key" : "") + (marks?.[pc.id] ? " " + marks[pc.id] : "")} r={pc.side === "us" ? 1.4 : 1.2} />
                {code && <text className="p-lbl" dy="0.345em" transform={lbl} style={code.length > 1 ? { fontSize: "1px" } : undefined}>{code}</text>}
              </g>
            );
          })}
        </g>
        {!!f.lift && <circle className="ball-shadow" cx={f.ball[0]} cy={f.ball[1]} r={0.5} />}
        <circle className="ball" cx={f.ball[0]} cy={f.ball[1] - (f.arc ?? 0)} r={0.6 * Math.max(1, big * 0.85) * (1 + 0.8 * (f.lift ?? 0))} />
      </g>
    </svg>
  );
}
