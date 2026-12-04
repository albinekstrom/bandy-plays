/* Keeping the device's offline copies (browser only): the service worker's registration, and
   fetching the plays from /api/offline into IndexedDB (db.ts). Never writes to a play. */
import { claim, offlineSupported, readCopies, store } from "./db";
import { refreshPlan, staleOf, type Holder, type OfflineBatch } from "./copies";
import type { Play } from "../types";

export type SyncResult = "ok" | "offline" | "signedOut" | "error";
type Who = Omit<Holder, "all">;
/** What the start page already knows: who is signed in, the plan, the plays he can see. */
export type Known = { who: Who; premium: boolean; list: { id: string; updatedAt: string }[] };

const MAX_IDS = 100; // more than this many in ?ids=: ask for all instead (a short URL)

async function fetchPlays(ids: string[] | null): Promise<OfflineBatch | "offline" | "signedOut" | "error"> {
  let res: Response;
  try {
    const q = ids && ids.length <= MAX_IDS ? `?ids=${encodeURIComponent(ids.join(","))}` : "";
    res = await fetch(`/api/offline${q}`, { cache: "no-store" });
  } catch { return "offline"; }
  if (res.status === 401) { await claim(null); return "signedOut"; }
  if (!res.ok) return "error";
  const b = (await res.json()) as OfflineBatch;
  if (ids) { const want = new Set(ids); b.plays = b.plays.filter(p => want.has(p.id)); }
  return b;
}

/** Refresh the copies: those kept now, or with `all` ("Spara alla för offline", and every
    refresh after it) every play the account can see. Each copy is saved again with the plan as
    it is now. With `known` (the start page) only the plays that changed are downloaded. A
    session that has ended (401: signed out, "Logga ut överallt" elsewhere) clears the copies. */
export async function sync({ all = false, known }: { all?: boolean; known?: Known } = {}): Promise<SyncResult> {
  if (!offlineSupported()) return "error";
  let cur = await readCopies().catch(() => null);
  if (known && cur && cur.holder.account !== known.who.account) { await claim(known.who.account); cur = null; }
  const every = all || !!cur?.holder.all;
  const saved = cur?.copies ?? [];
  if (!every && saved.length === 0) return "ok";

  if (known) {
    const plan = staleOf(saved.map(c => ({ id: c.id, updatedAt: c.play.updatedAt })), known.list, every);
    let fetched: Play[] = [];
    if (plan.fetch.length) {
      const b = await fetchPlays(plan.fetch);
      if (typeof b === "string") return b;
      fetched = b.plays;
    }
    const got = new Set(fetched.map(p => p.id));
    const skip = new Set([...plan.drop, ...plan.fetch]);
    const unchanged = saved.filter(c => !skip.has(c.id)).map(c => c.play);
    const vanished = plan.fetch.filter(id => !got.has(id)); // removed or unshared meanwhile
    await store({ ...known.who, all: every }, [...unchanged, ...fetched], known.premium, [...plan.drop, ...vanished]);
    return "ok";
  }

  const ids = saved.map(c => c.id);
  const b = await fetchPlays(every ? null : ids);
  if (typeof b === "string") return b;
  const plan = refreshPlan(cur?.holder.account === b.account ? ids : [], b.plays.map(p => p.id), every);
  const keep = new Set(plan.put);
  await store({ account: b.account, name: b.name, role: b.role, club: b.club, all: every }, b.plays.filter(p => keep.has(p.id)), b.premium, plan.drop);
  return "ok";
}

/** Keep one play just opened (the play page has it already: no request). */
export async function keepOne(who: Who, play: Play, premium: boolean): Promise<void> {
  if (!offlineSupported()) return;
  const cur = await readCopies().catch(() => null);
  await store({ ...who, all: cur?.holder.account === who.account && cur.holder.all }, [play], premium);
}

/** Register the service worker for this build (/sw.js?v=<build id>: a new deploy installs a new
    one) and tell it the page's language, so its offline page is in the same one. Production
    only: in `next dev` it would keep old files. */
export function registerOffline() {
  if (process.env.NODE_ENV !== "production" || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const v = encodeURIComponent(process.env.BUILD_ID ?? "0");
  navigator.serviceWorker.register(`/sw.js?v=${v}`, { scope: "/", updateViaCache: "none" })
    .then(() => navigator.serviceWorker.ready)
    .then(r => r.active?.postMessage({ type: "sync", lang: document.documentElement.lang }))
    .catch(() => { /* no worker (private mode, old browser): the app works as before */ });
}
