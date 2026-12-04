"use client";
/* The offline page (app/offline): what the service worker shows when the network fails (public/sw.js).
   It stands in for the address that was asked for: /spel/<id> shows that play, /presentera/<id>
   its presentation (a coach, Premium), anything else the list of plays kept on this device
   (lib/offline). Everything comes from the device: the board, playback and the 3D view are the
   editor's own, read only, with what the copy's plan gave when it was saved. Back online, the
   copies are refreshed silently and "Öppna" loads the live page. */
import { useEffect, useState } from "react";
import Editor from "./Editor";
import EmptyState from "./EmptyState";
import { PlayRow } from "./PlayList";
import { ClubProvider } from "@/lib/club";
import { offlineSupported, readCopies } from "@/lib/offline/db";
import { sync } from "@/lib/offline/sync";
import { mayPresent, viewOf, type Copy, type Holder, type OfflineView as View } from "@/lib/offline/copies";
import { shortWhen } from "@/lib/when";
import { useIntlTag, useT } from "@/lib/i18n/client";

type Kept = { holder: Holder; copies: Copy[] } | null;

/** Does the server answer? This page stands in for one the network failed to bring, so it
    counts as offline until /api/version answers (a rink's Wi-Fi without internet is "online"
    to the browser); checked again when the browser's network changes and every 30 s. */
function useReachable() {
  const [live, setLive] = useState(false);
  useEffect(() => {
    let alive = true;
    const ping = async () => {
      let ok = false;
      if (navigator.onLine) {
        try { ok = (await fetch("/api/version", { cache: "no-store" })).ok; } catch { /* no network */ }
      }
      if (alive) setLive(ok);
    };
    void ping();
    const timer = setInterval(ping, 30000);
    addEventListener("online", ping);
    addEventListener("offline", ping);
    return () => { alive = false; clearInterval(timer); removeEventListener("online", ping); removeEventListener("offline", ping); };
  }, []);
  return live;
}

export default function OfflineView() {
  const t = useT();
  const tag = useIntlTag();
  const online = useReachable();
  const [view, setView] = useState<View | null>(null);
  const [kept, setKept] = useState<Kept | undefined>(undefined); // undefined: not read yet

  useEffect(() => {
    // the global "Offline" sign steps aside for this page's own (globals.css)
    document.documentElement.dataset.offlineShell = "";
    const load = async () => {
      setView(viewOf(location.pathname));
      setKept(offlineSupported() ? await readCopies().catch(() => null) : null);
    };
    void load();
    return () => { delete document.documentElement.dataset.offlineShell; };
  }, []);

  // the server answers: bring the copies up to date (a session that has ended clears them)
  useEffect(() => {
    if (!online || !offlineSupported()) return;
    void sync().then(() => readCopies()).then(setKept).catch(() => {});
  }, [online]);

  const when = (iso: string) => shortWhen(iso, tag, t.common);
  const sign = (savedAt?: string) => (
    <div className={"offline-pill" + (savedAt ? "" : " inline")} role="status">
      <b>{online ? t.offline.backOnline : t.offline.badge}</b>
      {savedAt && <span>{t.offline.savedAt(when(savedAt))}</span>}
      {online && (
        <button type="button" className="update-go" onClick={() => location.replace(location.pathname === "/offline" ? "/" : location.href)}>
          {t.offline.openLive}
        </button>
      )}
    </div>
  );

  if (kept === undefined || view === null) return <main className="page"><p className="empty">{t.offline.loading}</p></main>;
  const copies = kept?.copies ?? [];
  const copy = view.kind === "play" ? copies.find(c => c.id === view.id) : undefined;

  if (copy && kept) {
    const present = view.kind === "play" && view.present && mayPresent(kept.holder.role, copy);
    return (
      <ClubProvider name={kept.holder.club}>
        {!present && sign(copy.savedAt)}
        <Editor key={copy.id + (present ? ":tv" : "")} initial={copy.play} readOnly offline present={present} premium={copy.premium}
          me={{ name: kept.holder.name, role: kept.holder.role }} />
      </ClubProvider>
    );
  }

  return (
    <main className="page offline-list">
      {sign()}
      <header className="app-head">
        <div className="app-head-row"><div className="title"><h1>{kept?.holder.club ?? t.offline.title}</h1></div></div>
      </header>
      {view.kind === "play" && <p className="msg" role="status">{t.offline.missing}</p>}
      {copies.length === 0 ? <EmptyState title={t.offline.empty} note={t.offline.emptyNote} /> : (
        <section className="plays-sec" aria-label={t.offline.title}>
          <p className="plays-count">{online ? t.offline.leadOnline : t.offline.lead}</p>
          <ul className="plays">
            {copies.map(c => (
              <PlayRow key={c.id} href={`/spel/${c.id}`}
                p={{ id: c.id, name: c.play.name, tags: c.play.tags, steps: c.play.steps.length, date: t.offline.savedAt(when(c.savedAt)) }} />
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
