"use client";
/* One play in the open demo (/demo/<id>): the real editor, saving into this browser. */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Play, PlayData } from "@/lib/types";
import { demoDaysLeft, demoStart, loadPlays, savePlays, seedPlay } from "@/lib/demo";
import { useT } from "@/lib/i18n/client";
import Editor from "./Editor";
import { DemoBanner } from "./Demo";
import LegalFooter from "./LegalFooter";

export default function DemoPlay({ id }: { id: string }) {
  const t = useT();
  const [play, setPlay] = useState<Play | null | undefined>(undefined); // undefined: not read yet
  const [daysLeft, setDaysLeft] = useState(0); // of the demo's premium

  useEffect(() => {
    // read after mount: the plays (and the first visit's date) are only in this browser
    const load = () => {
      setDaysLeft(demoDaysLeft(demoStart(), Date.now()));
      setPlay(loadPlays(() => seedPlay(t.demo.seed.name, t.demo.seed.steps)).find(p => p.id === id) ?? null);
    };
    load();
  }, [id, t]);

  const save = useCallback((d: { name: string } & PlayData) => {
    const plays = loadPlays(() => seedPlay(t.demo.seed.name, t.demo.seed.steps));
    const next: Play = { ...d, id, updatedAt: new Date().toISOString() };
    const i = plays.findIndex(p => p.id === id);
    // removed in another tab meanwhile: put it back (if there is room)
    savePlays(i >= 0 ? plays.map(p => (p.id === id ? next : p)) : [next, ...plays]);
  }, [id, t]);

  if (play) return <Editor key={play.id} initial={play} demo={{ save, daysLeft }} premium={daysLeft > 0} />;
  return (
    <main className="page demo-page">
      <DemoBanner />
      {play === null ? <>
        <p className="empty">{t.demo.missing}</p>
        <Link className="btn ghost" href="/demo">{t.demo.back}</Link>
      </> : <p className="empty">{t.demo.loading}</p>}
      <LegalFooter />
    </main>
  );
}
