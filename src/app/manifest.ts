import type { MetadataRoute } from "next";
import { getT } from "@/lib/i18n/server";

/* The web app manifest: Lovtac can be installed on a phone's home screen and opens like an app
   (plays kept for viewing without network: public/sw.js, lib/offline). Colours: --is (globals.css). */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const t = await getT();
  return {
    id: "/",
    name: t.app.name,
    short_name: t.app.name,
    description: t.app.description,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#F5F8FA",
    theme_color: "#F5F8FA",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
