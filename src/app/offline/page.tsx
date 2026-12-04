import type { Metadata } from "next";
import { getT } from "@/lib/i18n/server";
import OfflineView from "@/components/OfflineView";

/* The offline page: kept by the service worker (public/sw.js) and shown in place of a page the
   network can't deliver. Public and the same for everyone (proxy.ts lets it through and sets no
   cookie on it): it reads nothing on the server, only the plays kept on the device (OfflineView). */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.offline.title} · ${t.app.name}`, robots: { index: false, follow: false } };
}

export default function OfflinePage() {
  return <OfflineView />;
}
