"use client";
/* The open demo's play list (/demo): the visitor's plays from this browser only. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { Play } from "@/lib/types";
import { DEMO_MAX, loadPlays, newDemoPlay, savePlays, seedPlay } from "@/lib/demo";
import { useIntlTag, useT } from "@/lib/i18n/client";
import Rich from "./Rich";
import { DemoBanner, Locked } from "./Demo";
import LegalFooter from "./LegalFooter";

export default function DemoList() {
  const t = useT();
  const router = useRouter();
  const tag = useIntlTag();
  const fmt = useMemo(() => new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short" }), [tag]);
  const [plays, setPlays] = useState<Play[] | null>(null); // null until read from this browser
  const [armed, setArmed] = useState<string | null>(null); // "reset" or a play id: tap again to confirm
  const seed = () => seedPlay(t.demo.seed.name, t.demo.seed.steps);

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
    if (armed !== id) { setArmed(id); return; }
    setArmed(null);
    setPlays(savePlays((plays ?? []).filter(p => p.id !== id)));
  }
  function reset() {
    if (armed !== "reset") { setArmed("reset"); return; }
    setArmed(null);
    setPlays(savePlays([seed()]));
  }

  const sorted = plays ? [...plays].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : [];
  return (
    <main className="page demo-page">
      <DemoBanner />
      <header className="top">
        <div className="title">
          <span className="kicker">{t.demo.badge}</span>
          <h1>{t.demo.title}</h1>
        </div>
        <div className="bar">
          <button className="btn" type="button" onClick={create} disabled={!plays || full}>{t.home.newPlay}</button>
          <button className={"btn ghost" + (armed === "reset" ? " on" : "")} type="button" onClick={reset} disabled={!plays}>
            {armed === "reset" ? t.list.sure : t.demo.reset}
          </button>
          <Locked label={t.demo.shareTeam} />
        </div>
      </header>
      <p className="hint">{full ? t.demo.full(DEMO_MAX) : t.demo.intro(DEMO_MAX)}</p>
      {!plays ? (
        <p className="empty">{t.demo.loading}</p>
      ) : plays.length === 0 ? (
        <p className="empty"><Rich text={t.demo.empty} /></p>
      ) : (
        <ul className="plays">
          {sorted.map(p => (
            <li key={p.id}>
              <Link href={`/demo/${p.id}`} className="play-main">
                <span className="play-top">
                  <span className="play-name">{p.name || t.common.unnamedPlay}</span>
                  <span className="play-date">{fmt.format(new Date(p.updatedAt))}</span>
                </span>
              </Link>
              <button className={"btn ghost sm" + (armed === p.id ? " on" : "")} type="button" onClick={() => remove(p.id)}
                aria-label={armed === p.id ? t.list.sure : t.demo.removeAria(p.name)}>
                {armed === p.id ? t.list.sure : t.list.remove}
              </button>
            </li>
          ))}
        </ul>
      )}
      <LegalFooter />
    </main>
  );
}
