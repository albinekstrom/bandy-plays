import { test, before } from "node:test";
import assert from "node:assert/strict";

process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
let proxy: typeof import("../src/proxy").proxy;
let config: typeof import("../src/proxy").config;
let NextRequest: typeof import("next/server").NextRequest;
let makeToken: typeof import("../src/lib/session").makeToken;
let COOKIE: string;
before(async () => {
  ({ proxy, config } = await import("../src/proxy"));
  ({ NextRequest } = await import("next/server"));
  ({ makeToken, COOKIE } = await import("../src/lib/session"));
});

const req = (path: string, cookie?: string) =>
  new NextRequest(new URL(path, "https://lovtac.se"), cookie ? { headers: { cookie: `${COOKIE}=${cookie}` } } : undefined);
/** "next": let through; "login": sent to the login; 401: the API's answer. */
async function outcome(path: string, cookie?: string) {
  const r = await proxy(req(path, cookie));
  if (r.status === 401) return 401;
  const to = r.headers.get("location");
  if (to) return new URL(to).pathname === "/login" ? "login" : to;
  assert.equal(r.headers.get("x-middleware-next"), "1", path);
  return "next";
}
/* Next compiles the matcher like a path regex; this one is a plain regex already. */
const matched = (path: string) => config.matcher.some(m => new RegExp(`^${m}$`).test(path));

test("the start page is open to visitors (the page itself shows them the landing page)", async () => {
  assert.ok(matched("/"));
  assert.equal(await outcome("/"), "next");
  assert.equal(await outcome("/", await makeToken("daniel", 0)), "next");
});

test("only / itself is open: every other app page still needs a session", async () => {
  for (const path of ["/konton", "/uppstallning", "/spel/abc", "/presentera/abc", "/fjarr", "/index"]) {
    assert.ok(matched(path), path);
    assert.equal(await outcome(path), "login", path);
    assert.equal(await outcome(path, "junk"), "login", path);
    assert.equal(await outcome(path, await makeToken("daniel", 0)), "next", path);
  }
  assert.equal(await outcome("/api/plays"), 401);
  assert.equal(await outcome("/api/plays/abc/comments"), 401);
});

test("the demo stays open; token pages, legal pages and /media skip the proxy", async () => {
  assert.equal(await outcome("/demo"), "next");
  assert.equal(await outcome("/demo/skaffa"), "next");
  assert.equal(await outcome("/demox"), "login");
  for (const path of ["/login", "/login/kod", "/login/glomt", "/login/aterstall/abc", "/login/bekrafta/abc", "/dela/abc", "/lag/abc", "/inbjudan/abc", "/integritet", "/villkor", "/media/ice.svg", "/_next/static/x.js"]) {
    assert.ok(!matched(path), path);
  }
  // a folder named like an open one is not open
  assert.ok(matched("/mediax"));
});

test("/premium is open to visitors; Stripe's webhook skips the proxy (it is signed, no session)", async () => {
  assert.equal(await outcome("/premium"), "next");
  assert.equal(await outcome("/premiumx"), "login");
  assert.equal(await outcome("/premium/x"), "login");
  assert.ok(!matched("/api/stripe/webhook"));
  assert.ok(matched("/api/stripex"));
  assert.equal(await outcome("/api/stripex"), 401);
});

test("offline viewing: the service worker, the offline page, the manifest and icons skip the proxy (no session, no cookie)", () => {
  for (const path of ["/sw.js", "/offline", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/maskable-512.png", "/icon.svg", "/apple-icon.png"]) {
    assert.ok(!matched(path), path);
  }
  // what the offline page reads is behind a session
  assert.ok(matched("/api/offline"));
});

test("/api/offline needs a session", async () => {
  assert.equal(await outcome("/api/offline"), 401);
  assert.equal(await outcome("/api/offline?ids=a,b"), 401);
});

const setCookie = (r: Response) => r.headers.get("set-cookie") ?? "";

test("rolling sign-in: a session older than a day is re-issued for a year, same name and version", async () => {
  const { MAX_AGE, checkToken } = await import("../src/lib/session");
  const twoDaysAgo = Date.now() - 2 * 24 * 3600 * 1000;
  const old = await makeToken("daniel", 3, twoDaysAgo);
  for (const path of ["/", "/konton", "/api/plays"]) {
    const r = await proxy(req(path, old));
    const c = setCookie(r);
    assert.match(c, new RegExp(`^${COOKIE}=`), path);
    const fresh = decodeURIComponent(c.split(";")[0].slice(COOKIE.length + 1));
    assert.deepEqual(await checkToken(fresh), { name: "daniel", version: 3 }, path);
    const exp = Number(fresh.split(".")[1]);
    assert.ok(Math.abs(exp - (Date.now() / 1000 + MAX_AGE)) < 60, path);
    assert.match(c, /HttpOnly/i);
  }
});

test("rolling sign-in: no new cookie for a fresh session, a bad one or a redirect", async () => {
  assert.equal(setCookie(await proxy(req("/konton", await makeToken("daniel", 0)))), "");
  assert.equal(setCookie(await proxy(req("/konton", "junk"))), "");
  // an expired cookie is not revived
  const expired = await makeToken("daniel", 0, Date.now() - 400 * 24 * 3600 * 1000);
  assert.equal(await outcome("/konton", expired), "login");
  assert.equal(setCookie(await proxy(req("/konton", expired))), "");
});
