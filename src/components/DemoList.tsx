"use client";
/* The open demo (/demo): the example play playing itself above a three-step guide, then the
   visitor's plays from this browser only. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { Play } from "@/lib/types";
import { DEMO_MAX, loadPlays, newDemoPlay, savePlays, seedPlay } from "@/lib/demo";
import { useIntlTag, useT } from "@/lib/i18n/client";
import { shortWhen } from "@/lib/when";
import EmptyState from "./EmptyState";
import PlayMenu from "./PlayMenu";
import { PlayRow } from "./PlayList";
import PlayPreview from "./PlayPreview";
import { GET_URL } from "./Demo";
import LegalFooter from "./LegalFooter";
import LangSwitch from "./LangSwitch";
import Rich from "./Rich";
import Icon from "./Icon";

export default function DemoList() {
  const t = useT();
  const router = useRouter();
  const tag = useIntlTag();
  const [plays, setPlays] = useState<Play[] | null>(null); // null until read from this browser
  const [armed, setArmed] = useState<"reset" | null>(null); // tap again to confirm
  const seed = () => seedPlay(t.demo.seed.name, t.demo.seed.steps);
  // the preview always shows the example, whatever the visitor has done to his copy
  const example = useMemo(() => seedPlay(t.demo.seed.name, t.demo.seed.steps), [t]);

  useEffect(() => {
    // read after mount: the server has no plays and the first render has to match it
    const load = () => setPlays(loadPlays(() => seedPlay(t.demo.seed.name, t.demo.seed.steps)));
    load();
  }, [t]);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(null), 3000);
    return () => clearTimeout(timer);
  }, [armed]);

  const full = !!plays && plays.length >= DEMO_MAX;
  function create() {
    if (!plays || full) return;
    const play = newDemoPlay(t.common.newPlay);
    savePlays([play, ...plays]);
    router.push(`/demo/${play.id}`);
  }
  function remove(id: string) {
    setPlays(savePlays((plays ?? []).filter(p => p.id !== id)));
  }
  function reset() {
    if (armed !== "reset") { setArmed("reset"); return; }
    setArmed(null);
    setPlays(savePlays([seed()]));
  }

  const sorted = plays ? [...plays].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : [];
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
            <Link className="btn big" href={GET_URL}>{t.demo.get}</Link>
          </div>
          <PlayPreview data={example} name={example.name} />
        </section>
        <section className="demo-list" aria-labelledby="demo-list-h">
          <div className="demo-list-head">
            <h2 id="demo-list-h">{t.demo.listTitle}</h2>
            <span className="app-actions">
              <button className={"btn ghost" + (armed === "reset" ? " on" : "")} type="button" onClick={reset} disabled={!plays}>
                <Icon name="undo" />{armed === "reset" ? t.list.sure : t.demo.reset}
              </button>
              <button className="btn" type="button" onClick={create} disabled={!plays || full}><Icon name="plus" />{t.home.newPlay}</button>
            </span>
          </div>
          <p className="plays-count">{full ? t.demo.full(DEMO_MAX) : t.demo.intro(DEMO_MAX)}</p>
          {!plays ? (
            <p className="empty">{t.demo.loading}</p>
          ) : plays.length === 0 ? (
            <EmptyState title={t.home.firstPlay} note={t.demo.empty}>
              <button className="btn" type="button" onClick={create}><Icon name="plus" />{t.home.newPlay}</button>
            </EmptyState>
          ) : (
            <ul className="plays">
              {sorted.map(p => (
                <PlayRow key={p.id} href={`/demo/${p.id}`}
                  p={{ id: p.id, name: p.name, steps: p.steps.length, date: shortWhen(p.updatedAt, tag, t.common) }}
                  menu={<PlayMenu id={p.id} name={p.name || t.common.unnamedPlay} href={`/demo/${p.id}`} onRemove={() => remove(p.id)} />} />
              ))}
            </ul>
          )}
        </section>
      </main>
      <LegalFooter />
    </div>
  );
}
