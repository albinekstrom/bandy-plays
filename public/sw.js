/* Lovtac's service worker: viewing plays without network (issue #64). Viewing only: nothing is
   ever written through it, and it never answers for anything but public files and the offline page.

   - /_next/static (hashed, immutable): cache first.
   - /media/** and the icons (textures, the 3D model, pictures): from the cache, refreshed behind.
   - A page (navigation) always goes to the network and is never cached. When the network fails,
     or is slower than SLOW_MS on the start page or a play, the offline page (/offline, cached at
     install) answers instead: it reads the plays saved on this device (IndexedDB, written by the
     page: lib/offline) and shows the list, the play or its presentation for the URL asked for.
   - Never touched: other origins, anything but GET, /api (the editor's saves, Stripe), /platform,
     /login*, token links (/inbjudan, /lag, /dela), the phone remote (/fjarr), RSC and other fetches
     (Next falls back to a full navigation when they fail, which lands here as a page).
   Nothing user-specific is ever stored by it: the offline page holds no data of its own.

   Registered as /sw.js?v=<build id> (components/OfflineStatus): a new deploy is a new script, so
   the new worker installs, caches its own offline page and files, takes over at once and drops the
   caches of the old build. It never reloads a page: an open editor keeps saving (its requests are
   not touched) and the update notice asks before reloading. */

const VERSION = versionOf(self.location.href);
const SHELL = "lovtac-shell-" + VERSION;   // the offline page and the files it needs, this build
const STATIC = "lovtac-static-" + VERSION; // other /_next/static files met at run time, this build
const MEDIA = "lovtac-media";              // /media/** and icons, kept across builds (refreshed behind)
const SHELL_URL = "/offline";
const SLOW_MS = 10000;

/* ---------- the rules (pure: test/offline-sw.test.ts) ---------- */

/** The build id from the script's own URL (?v=), or "0". */
function versionOf(href) {
  const v = new URL(href).searchParams.get("v") || "";
  return /^[A-Za-z0-9._-]{1,100}$/.test(v) ? v : "0";
}

const NEVER = ["/platform", "/api", "/login", "/inbjudan", "/lag", "/dela", "/fjarr", "/sw.js", "/_next/image", "/_next/data"];
const ICONS = ["/icon.svg", "/apple-icon.png", "/favicon.ico"];
const under = (path, dir) => path === dir || path.startsWith(dir + "/");

/** What to do with a request: "pass" (the browser does it, the worker stays out), "static",
    "media" or "page". `req`: { url, method, mode, range } (range: it has a Range header). */
function routeOf(req, origin) {
  if (req.method !== "GET" || req.range) return "pass";
  const url = new URL(req.url);
  if (url.origin !== origin) return "pass";
  const path = url.pathname;
  if (path.startsWith("/platform") || NEVER.some(d => under(path, d))) return "pass";
  if (path.startsWith("/_next/static/")) return "static";
  if (under(path, "/media") || under(path, "/icons") || ICONS.includes(path)) return "media";
  if (req.mode === "navigate") return "page";
  return "pass";
}

/** Pages worth answering with the saved copy when the network is only slow, not gone. */
function waitsForShell(path) {
  return path === "/" || /^\/(?:spel|presentera)\/[^/]+\/?$/.test(path);
}

/** May this response be kept? A whole, plain same-origin 200 that sets no cookie and
    doesn't forbid storing. (The offline page itself is fetched and kept by precache().) */
function storable(res) {
  if (!res || res.status !== 200 || (res.type !== "basic" && res.type !== "default")) return false;
  if (res.headers.has("set-cookie")) return false;
  return !/no-store/i.test(res.headers.get("cache-control") || "");
}

/** The build's files the offline page's HTML names: scripts, styles and fonts, whether in a tag
    or in the inline flight data (where paths are JSON strings without the /_next/ prefix). */
function shellAssets(html) {
  const out = new Set();
  // right after a quote (escaped in the flight data): never a path on another host
  const re = /\\?"(?:\/_next\/)?(static\/[A-Za-z0-9._~\/-]+\.(?:js|css|woff2?|ttf|otf))/g;
  for (const m of html.matchAll(re)) out.add("/_next/" + m[1]);
  return [...out];
}

/** The language the offline page was rendered in (<html lang="sv">). */
function langOf(html) {
  const m = /<html[^>]*\blang="([a-z]{2})"/i.exec(html);
  return m ? m[1] : null;
}

/** This worker's caches that belong to another build (the media cache is shared). */
function oldCaches(names, version) {
  const keep = ["lovtac-shell-" + version, "lovtac-static-" + version, MEDIA];
  return names.filter(n => n.startsWith("lovtac-") && !keep.includes(n));
}

if (typeof module === "object" && module.exports) {
  module.exports = { versionOf, routeOf, waitsForShell, storable, shellAssets, langOf, oldCaches, SLOW_MS };
}

/* ---------- the worker ---------- */

/** Fetch the offline page (in the language of the visitor's cookie) and every file it needs
    that isn't kept yet. Throws when any of it fails: the old worker then stays. */
async function precache() {
  const res = await fetch(SHELL_URL, { credentials: "same-origin", cache: "no-store" });
  if (!res.ok || res.redirected || new URL(res.url).pathname !== SHELL_URL) throw new Error("no offline page");
  const html = await res.clone().text();
  const cache = await caches.open(SHELL);
  const missing = [];
  for (const url of shellAssets(html)) if (!(await caches.match(url, { ignoreSearch: true }))) missing.push(url);
  await cache.addAll(missing);
  await cache.put(SHELL_URL, res);
}

/** The kept offline page: this build's, else any build's (an update that hasn't installed yet). */
async function shell() {
  return (await caches.match(SHELL_URL, { cacheName: SHELL })) || (await caches.match(SHELL_URL)) || null;
}

async function cacheFirst(req) {
  const hit = await caches.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (storable(res)) await (await caches.open(STATIC)).put(req, res.clone());
  return res;
}

async function media(event) {
  const req = event.request;
  const cache = await caches.open(MEDIA);
  const hit = await cache.match(req);
  const fresh = fetch(req).then(async res => {
    if (storable(res)) await cache.put(req, res.clone());
    return res;
  });
  if (!hit) return fresh;
  event.waitUntil(fresh.catch(() => {}));
  return hit;
}

async function page(req) {
  const net = fetch(req);
  net.catch(() => {}); // answered by the offline page instead
  const fallback = async () => (await shell()) || Response.error();
  if (!waitsForShell(new URL(req.url).pathname)) return net.catch(fallback);
  let timer;
  const slow = new Promise(done => { timer = setTimeout(done, SLOW_MS, "slow"); });
  try {
    const first = await Promise.race([net, slow]);
    if (first !== "slow") return first;
    return (await shell()) || (await net); // nothing saved yet: keep waiting for the network
  } catch {
    return fallback();
  } finally {
    clearTimeout(timer);
  }
}

if (typeof module !== "object") {
  self.addEventListener("install", event => {
    // where the browser can (Chrome's static routing), /platform never even starts the worker
    if (event.addRoutes && typeof URLPattern === "function") {
      event.waitUntil(event.addRoutes([
        { condition: { urlPattern: new URLPattern({ pathname: "/platform*" }) }, source: "network" },
        { condition: { urlPattern: new URLPattern({ pathname: "/api/*" }) }, source: "network" },
      ]).catch(() => {}));
    }
    event.waitUntil(precache().then(() => self.skipWaiting()));
  });

  self.addEventListener("activate", event => {
    event.waitUntil((async () => {
      await Promise.all(oldCaches(await caches.keys(), VERSION).map(n => caches.delete(n)));
      await self.clients.claim();
    })());
  });

  self.addEventListener("fetch", event => {
    const req = event.request;
    const kind = routeOf({ url: req.url, method: req.method, mode: req.mode, range: req.headers.has("range") }, self.location.origin);
    if (kind === "static") event.respondWith(cacheFirst(req));
    else if (kind === "media") event.respondWith(media(event));
    else if (kind === "page") event.respondWith(page(req));
  });

  // a page in another language than the kept offline page: keep it in that language
  self.addEventListener("message", event => {
    const d = event.data;
    if (!d || d.type !== "sync" || typeof d.lang !== "string") return;
    event.waitUntil((async () => {
      const kept = await shell();
      if (kept && langOf(await kept.text()) === d.lang) return;
      await precache().catch(() => {});
    })());
  });
}
