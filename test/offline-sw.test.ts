/* The service worker's rules (public/sw.js): what it answers for, what it may keep, which
   caches a new build drops. The worker is plain JS; it is run here in a bare context. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

type Req = { url: string; method?: string; mode?: string; range?: boolean };
type Sw = {
  versionOf(href: string): string;
  routeOf(req: Req & { method: string; mode: string }, origin: string): "pass" | "static" | "media" | "page";
  waitsForShell(path: string): boolean;
  storable(res: unknown): boolean;
  shellAssets(html: string): string[];
  langOf(html: string): string | null;
  oldCaches(names: string[], version: string): string[];
};

const src = readFileSync(join(__dirname, "..", "public", "sw.js"), "utf8");
const listeners: string[] = [];
const ctx = {
  module: { exports: {} as Sw },
  self: { location: { href: "https://lovtac.se/sw.js?v=build-1", origin: "https://lovtac.se" }, addEventListener: (t: string) => listeners.push(t) },
  URL,
};
vm.runInNewContext(src, ctx);
const sw = ctx.module.exports;
const ORIGIN = "https://lovtac.se";
const route = (path: string, r: Omit<Req, "url"> = {}) =>
  sw.routeOf({ url: ORIGIN + path, method: r.method ?? "GET", mode: r.mode ?? "navigate", range: r.range }, ORIGIN);

test("loaded as a module, the worker registers no listeners", () => {
  assert.deepEqual(listeners, []);
});

test("the build id comes from the script's URL; anything odd is 0", () => {
  assert.equal(sw.versionOf("https://lovtac.se/sw.js?v=dpl_abc-1.2"), "dpl_abc-1.2");
  assert.equal(sw.versionOf("https://lovtac.se/sw.js"), "0");
  assert.equal(sw.versionOf("https://lovtac.se/sw.js?v=a/b"), "0");
  assert.equal(sw.versionOf("https://lovtac.se/sw.js?v=" + "x".repeat(101)), "0");
});

test("pages are answered (network first, the offline page as fallback); public files are kept", () => {
  for (const p of ["/", "/spel/abc", "/presentera/abc", "/offline", "/konton", "/uppstallning", "/premium"]) assert.equal(route(p), "page", p);
  assert.equal(route("/_next/static/chunks/a1.js", { mode: "no-cors" }), "static");
  assert.equal(route("/_next/static/media/font.woff2", { mode: "cors" }), "static");
  for (const p of ["/media/ice.svg", "/media/models/player.glb", "/media/textures/ice.webp", "/icons/icon-192.png", "/icon.svg", "/apple-icon.png", "/favicon.ico"]) {
    assert.equal(route(p, { mode: "no-cors" }), "media", p);
  }
});

test("never touched: /platform, the API, sign-in and token pages, the remote, writes, other sites", () => {
  const never = [
    "/platform", "/platform/konton", "/platformx",
    "/api/plays", "/api/plays/abc", "/api/offline", "/api/version", "/api/stripe/webhook", "/api/fjarr/123",
    "/login", "/login/kod", "/login/glomt", "/login/aterstall/tok", "/login/bekrafta/tok",
    "/inbjudan/tok", "/lag/tok", "/dela/tok", "/fjarr", "/fjarr/123", "/sw.js", "/_next/image?url=x",
  ];
  for (const p of never) {
    assert.equal(route(p), "pass", p);
    assert.equal(route(p, { mode: "cors" }), "pass", p);
  }
  // a server action, a save, a sign-in: not GET
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    assert.equal(route("/spel/abc", { method }), "pass", method);
    assert.equal(route("/", { method }), "pass", method);
    assert.equal(route("/_next/static/chunks/a.js", { method }), "pass", method);
  }
  // Next's RSC fetches and other fetches of pages (not navigations): the browser's
  assert.equal(route("/spel/abc?_rsc=1x", { mode: "cors" }), "pass");
  assert.equal(route("/", { mode: "same-origin" }), "pass");
  // a range request (video, audio): the browser's
  assert.equal(route("/media/clip.mp4", { mode: "no-cors", range: true }), "pass");
  // another site
  assert.equal(sw.routeOf({ url: "https://example.com/_next/static/a.js", method: "GET", mode: "no-cors" }, ORIGIN), "pass");
  assert.equal(sw.routeOf({ url: "https://example.com/", method: "GET", mode: "navigate" }, ORIGIN), "pass");
});

test("a slow network falls back to the saved copy only on the start page and a play", () => {
  for (const p of ["/", "/spel/abc", "/spel/abc/", "/presentera/abc"]) assert.ok(sw.waitsForShell(p), p);
  for (const p of ["/konton", "/spel", "/spel/abc/x", "/offline", "/premium"]) assert.ok(!sw.waitsForShell(p), p);
});

const res = (status: number, headers: Record<string, string> = {}, type = "basic") => ({ status, type, headers: new Headers(headers) });

test("only a whole, plain 200 without a cookie or no-store is kept", () => {
  assert.ok(sw.storable(res(200, { "cache-control": "public, max-age=31536000, immutable" })));
  assert.ok(sw.storable(res(200, {}, "default")));
  assert.ok(!sw.storable(res(200, { "set-cookie": "s=1" })));
  assert.ok(!sw.storable(res(200, { "cache-control": "private, no-cache, no-store, max-age=0" })));
  assert.ok(!sw.storable(res(206)));
  assert.ok(!sw.storable(res(404)));
  assert.ok(!sw.storable(res(302)));
  assert.ok(!sw.storable(res(200, {}, "opaque")));
  assert.ok(!sw.storable(res(0, {}, "opaqueredirect")));
  assert.ok(!sw.storable(null));
});

test("the offline page's files: tags and the inline flight data, once each, only the build's own", () => {
  const html = `<!DOCTYPE html><html lang="en" class="x"><head>
    <link rel="stylesheet" href="/_next/static/css/app-1.css" data-precedence="next"/>
    <link rel="preload" href="/_next/static/media/barlow-2.p.woff2" as="font" crossorigin=""/>
    <script src="/_next/static/chunks/main-3.js?dpl=abc" async=""></script>
    <script src="/_next/static/chunks/main-3.js" async=""></script>
    <script src="https://cdn.example.com/static/chunks/evil.js"></script>
    </head><body><script>self.__next_f.push([1,"5:I[\\"123\\",[\\"static/chunks/editor-4.js\\",\\"static/chunks/x-5.js\\"],\\"default\\"]"])</script></body></html>`;
  assert.deepEqual([...sw.shellAssets(html)].sort(), [ // (an array of the worker's own realm: copied)
    "/_next/static/chunks/editor-4.js",
    "/_next/static/chunks/main-3.js",
    "/_next/static/chunks/x-5.js",
    "/_next/static/css/app-1.css",
    "/_next/static/media/barlow-2.p.woff2",
  ]);
  assert.equal(sw.langOf(html), "en");
  assert.equal(sw.langOf("<html class=\"a\" lang=\"sv\">"), "sv");
  assert.equal(sw.langOf("<p>no html tag</p>"), null);
});

test("a new build drops the old build's caches and keeps the media, its own and anyone else's", () => {
  const names = ["lovtac-shell-old", "lovtac-static-old", "lovtac-shell-new", "lovtac-static-new", "lovtac-media", "other-app"];
  assert.deepEqual(sw.oldCaches(names, "new"), ["lovtac-shell-old", "lovtac-static-old"]);
  assert.deepEqual(sw.oldCaches(["lovtac-media"], "new"), []);
});
