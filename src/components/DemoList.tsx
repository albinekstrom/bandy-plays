"use client";
/* The open demo (/demo): the example play playing itself beside a three-step guide. The demo
   is that one play, kept in this browser only; the visitor opens it to play or edit it. */
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { demoDaysLeft, demoStart, loadPlays, savePlays, seedPlay } from "@/lib/demo";
import { useT } from "@/lib/i18n/client";
import PlayPreview from "./PlayPreview";
import { GET_URL } from "./Demo";
import LegalFooter from "./LegalFooter";
import LangSwitch from "./LangSwitch";
import Rich from "./Rich";
import Icon from "./Icon";

export default function DemoList() {
  const t = useT();
  const [id, setId] = useState<string | null>(null); // the visitor's copy of the example, once read
  const [armed, setArmed] = useState(false); // tap Reset again to confirm
  const [daysLeft, setDaysLeft] = useState<number | null>(null); // of the demo's premium, once read
  const seed = () => seedPlay(t.demo.seed.name, t.demo.seed.steps);
  // the preview always shows the example, whatever the visitor has done to his copy
  const example = useMemo(() => seedPlay(t.demo.seed.name, t.demo.seed.steps), [t]);

  useEffect(() => {
    // read after mount: the server has no plays and the first render has to match it.
    // The demo is one play: the example. Older visits may have stored more; only the first is used.
    const load = () => {
      setDaysLeft(demoDaysLeft(demoStart(), Date.now())); // the first visit starts the 30 days
      const plays = loadPlays(() => seedPlay(t.demo.seed.name, t.demo.seed.steps));
      setId((plays[0] ?? savePlays([seedPlay(t.demo.seed.name, t.demo.seed.steps)])[0]).id);
    };
    load();
  }, [t]);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);

  function reset() {
    if (!armed) { setArmed(true); return; }
    setArmed(false);
    setId(savePlays([seed()])[0].id);
  }

  return (
    <div className="demo-home ice">
      <header className="demo-top">
        <Link className="wm" href="/"><span className="wm-mark" aria-hidden="true" />{t.app.name}</Link>
        <span className="demo-top-end">
          <LangSwitch />
          <Link className="gate-go" href="/login">{t.demo.login}</Link>
        </span>
      </header>
      <main className="demo-main">
        <section className="demo-hero" aria-labelledby="demo-h">
          <div className="demo-intro">
            <div className="title"><h1 id="demo-h">{t.demo.title}</h1></div>
            <p className="demo-lead">{t.demo.lead}</p>
            <ol className="tips" aria-label={t.demo.tipsAria}>
              <li><span className="tip-n" aria-hidden="true">1</span><span><Rich text={t.demo.tip1} /></span></li>
              {/* a phone has no edit mode: say where drawing works instead */}
              <li><span className="tip-n" aria-hidden="true">2</span><span className="wide-only"><Rich text={t.demo.tip2} /></span><span className="phone-only"><Rich text={t.demo.tip2Phone} /></span></li>
              <li><span className="tip-n" aria-hidden="true">3</span><span>{t.demo.tip3}</span></li>
            </ol>
            <span className="demo-actions">
              {id ? <Link className="btn big" href={`/demo/${id}`}><Icon name="play" />{t.demo.open}</Link>
                : <span className="btn big" aria-disabled="true"><Icon name="play" />{t.demo.open}</span>}
              <button className={"btn ghost" + (armed ? " on" : "")} type="button" onClick={reset} disabled={!id}>
                <Icon name="undo" />{armed ? t.list.sure : t.demo.reset}
              </button>
            </span>
            <Link className="gate-go" href={GET_URL}>{t.demo.get}<Icon name="right" size={18} /></Link>
            {daysLeft !== null && <p className="demo-left">{daysLeft > 0 ? t.demo.premiumDays(daysLeft) : t.demo.premiumOver}</p>}
          </div>
          <PlayPreview data={example} name={example.name} />
        </section>
      </main>
      <LegalFooter />
    </div>
  );
}
