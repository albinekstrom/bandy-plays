"use client";
/* A real play playing itself, step after step, on the board's own drawing and motion
   (plan/frameAt): the preview on the start page and the demo. Pauses off screen; with
   reduced motion it stands still and the step dots move it on. */
import { useEffect, useMemo, useRef, useState } from "react";
import PlayDiagram from "./PlayDiagram";
import { frameAt, plan, type Frame } from "@/lib/play";
import { useT } from "@/lib/i18n/client";
import type { PlayData } from "@/lib/types";

const HOLD = 0.9;   // seconds to read a step before it plays
const RESTART = 2;  // seconds on the last step before it starts over

export default function PlayPreview({ data, name, portrait = false, big = 1.15, bar = true }: {
  data: PlayData;
  name: string;
  portrait?: boolean;
  big?: number;
  bar?: boolean;
}) {
  const t = useT();
  const steps = data.steps;
  const n = steps.length;
  const [k, setK] = useState(0);
  const [frame, setFrame] = useState<Frame | undefined>(undefined);
  const [auto, setAuto] = useState(true);
  const host = useRef<HTMLElement>(null);
  const plans = useMemo(() => steps.slice(0, -1).map((s, i) => plan(s, steps[i + 1])), [steps]);

  useEffect(() => {
    if (!auto || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let seen = true, raf = 0, last = performance.now(), cur = k, clock = 0;
    const io = new IntersectionObserver(es => { seen = es.some(e => e.isIntersecting); });
    if (host.current) io.observe(host.current);
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (seen && !document.hidden) {
        clock += dt;
        if (cur >= n - 1) {
          if (clock > RESTART) { cur = 0; clock = 0; setK(0); setFrame(undefined); }
        } else if (clock > HOLD) {
          const pl = plans[cur], u = clock - HOLD;
          if (u >= pl.T) { cur += 1; clock = 0; setK(cur); setFrame(undefined); }
          else setFrame(frameAt(pl, u));
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); io.disconnect(); };
  }, [auto, k, n, plans]);

  const go = (i: number) => { setAuto(false); setK(i); setFrame(undefined); };
  return (
    <figure className="preview" ref={host}>
      <PlayDiagram data={data} step={k} frame={frame} arrows={[k]} portrait={portrait} big={big}
        label={t.demo.previewAria(name)} />
      {bar && (
        <figcaption className="preview-bar">
          <span className="preview-dots" role="group" aria-label={t.editor.stepsNav}>
            {steps.map((s, i) => (
              <button key={s.id} type="button" className={(i === k ? "cur" : i < k ? "done" : "") + (s.arrows.some(a => a.kind === "pass") ? " pass" : "")}
                aria-label={t.editor.stepHeading(i + 1, n)} aria-current={i === k ? "step" : undefined} onClick={() => go(i)}>{i + 1}</button>
            ))}
          </span>
          <span className="preview-text">
            <span className="cap-k">{t.editor.stepHeading(k + 1, n)}</span>
            <span className="preview-step">{steps[k].text}</span>
          </span>
        </figcaption>
      )}
    </figure>
  );
}
