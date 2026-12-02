"use client";
/* The start page's pictures: all of them are the app's own drawing of one real play (the
   demo's example, built with the editor's rules), never a mock-up. */
import { useMemo } from "react";
import PlayDiagram from "../PlayDiagram";
import PlayPreview from "../PlayPreview";
import { seedPlay } from "@/lib/demo";
import { positionName, sportOf } from "@/lib/sports";
import { useT } from "@/lib/i18n/client";
import type { Play } from "@/lib/types";
import Icon from "../Icon";

function useExample(): Play {
  const t = useT();
  return useMemo(() => seedPlay(t.demo.seed.name, t.demo.seed.steps), [t]);
}
const idOf = (p: Play, code: string) => p.pieces.find(x => x.side === "us" && x.label === code)?.id ?? "";

export function HeroPreview() {
  const p = useExample();
  return <PlayPreview data={p} name={p.name} />;
}

/* the old way: every arrow of the whole play at once, in chalk */
export function ChalkBoard() {
  const t = useT();
  const p = useExample();
  return (
    <div className="chalkboard">
      <PlayDiagram data={p} arrows="all" className="chalk" label={t.landing.boardAria} />
    </div>
  );
}

/* the Lovtac way: the same play, one step at a time */
export function MiniSteps() {
  const t = useT();
  const p = useExample();
  return (
    <div className="mini-steps">
      {[0, 1, 2].map(k => (
        <figure key={k}>
          <figcaption><span className={"tip-n" + (k === 1 ? "" : " round")} aria-hidden="true">{k + 1}</span>{t.editor.stepHeading(k + 1, p.steps.length)}</figcaption>
          <PlayDiagram data={p} step={k} big={1.5} label={`${t.editor.stepHeading(k + 1, p.steps.length)}: ${p.steps[k].text}`} />
        </figure>
      ))}
    </div>
  );
}

/* "Så funkar det": 1 the lineup with one player picked up, 2 the first step drawn, 3 a phone */
export function HowStep({ n }: { n: 1 | 2 | 3 }) {
  const t = useT();
  const p = useExample();
  const how = t.landing.how[n - 1];
  if (n === 1) return <PlayDiagram data={p} arrows="none" big={1.4} marks={{ [idOf(p, "VH")]: "selected" }} label={how.aria} />;
  if (n === 2) return <PlayDiagram data={p} step={0} big={1.4} label={how.aria} />;
  return (
    <div className="how-share" role="img" aria-label={how.aria}>
      <Phone title={t.landing.exampleTeam}><PlayDiagram data={p} step={2} portrait big={1.6} /></Phone>
      <div className="how-link" aria-hidden="true">
        <span className="lbl">{t.landing.teamLink}</span>
        <span className="how-url"><Icon name="link" size={18} />{t.landing.teamLinkExample}</span>
        <span className="btn ghost"><Icon name="copy" />{t.common.copy}</span>
      </div>
    </div>
  );
}

function Phone({ title, children, big = false }: { title: string; children: React.ReactNode; big?: boolean }) {
  return (
    <div className={"phone" + (big ? " big" : "")}>
      <span className="phone-title">{title}</span>
      <div className="phone-body">{children}</div>
    </div>
  );
}

/* the play on a player's phone, with a question on a step and the coach's answer */
export function PhoneComments() {
  const t = useT();
  const p = useExample();
  return (
    <div className="phone-wrap">
      <div className="phone big">
        <span className="phone-title"><span className="kicker">{t.landing.exampleTeam}</span>{p.name}</span>
        <div className="phone-body"><PlayPreview data={p} name={p.name} portrait big={1.5} /></div>
      </div>
      <div className="comment-card sign" aria-label={t.comments.title} role="group">
        <b className="comment-card-h">{t.comments.title}</b>
        <div><span className="comment-who">{t.roles.player}<span className="tagpill">{t.comments.step(3)}</span></span><p>{t.landing.exampleQuestion}</p></div>
        <div><span className="comment-who">{t.landing.coach}<span className="tagpill coach">{t.landing.coach}</span></span><p>{t.landing.exampleAnswer}</p></div>
      </div>
    </div>
  );
}

/* the quiz, answered wrong: the right receiver in green, the wrong tap in red */
export function QuizPicture() {
  const t = useT();
  const p = useExample();
  const sport = sportOf(p);
  const name = (code: string) => positionName(t, sport, code).toLocaleLowerCase();
  const holder = p.steps[1].ball.holder;
  const holderCode = p.pieces.find(x => x.id === holder)?.label ?? "VB";
  const right = p.steps[2].ball.holder ?? "";
  const rightCode = p.pieces.find(x => x.id === right)?.label ?? "VM";
  return (
    <figure className="quiz-pic">
      <p className="quiz-pic-q"><span className="cap-k">{t.editor.quizQuestion(1)}</span> {t.editor.quizAsk(name(holderCode))}</p>
      <PlayDiagram data={p} step={1} arrows="none" big={1.25} marks={{ [right]: "quiz-right", [idOf(p, "VH")]: "quiz-wrong" }}
        label={`${t.editor.quizAsk(name(holderCode))} ${t.editor.quizWrong(name(rightCode))}`} />
      <p className="quiz-pic-a"><Icon name="close" />{t.editor.quizWrong(name(rightCode))}</p>
    </figure>
  );
}
