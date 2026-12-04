"use client";
/* A small "Offline" sign while the browser has no network (every page; the offline page shows
   its own, with when the copy was saved: OfflineView). */
import { useSyncExternalStore } from "react";
import { useT } from "@/lib/i18n/client";

const subscribe = (cb: () => void) => {
  addEventListener("online", cb);
  addEventListener("offline", cb);
  return () => { removeEventListener("online", cb); removeEventListener("offline", cb); };
};

/** Is the browser online? (Always true on the server and while hydrating.) */
export function useOnline() {
  return useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
}

export default function OfflineStatus() {
  const t = useT();
  if (useOnline()) return null;
  return <div className="offline-pill global" role="status"><b>{t.offline.badge}</b></div>;
}
