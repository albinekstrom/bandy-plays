import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as nodeModule from "node:module";

/* The routes, server actions and pages themselves on the file store, called directly:
   next/headers and next/cache are swapped for test/support/next-request.mjs, whose cookie
   jar stands in for the browser's.
   - Gratis: every write works as before; Premium's server routes (presentation, the phone
     remote) refuse a team without it; /premium without Stripe keys;
   - /platform's pages and CSV: 404 unless the operator is signed in;
   - its actions: nothing without a platform session; status, invite, new team, lock/unlock,
     log out everywhere, each in the audit log;
   - the first team's Fri premium, once. */
const SHIM = new URL("./support/next-request.mjs", import.meta.url).href;
// pages are called, never rendered: client modules (next/link, the client i18n context) are
// stubbed, and next/navigation is its server build, as Next resolves it for server code
const STUB = new URL("./support/client-stub.mjs", import.meta.url).href;
const NAV = new URL("../node_modules/next/dist/client/components/navigation.react-server.js", import.meta.url).href;
const SWAP: Record<string, string> = {
  "next/headers": SHIM, "next/cache": SHIM, "next/navigation": NAV,
  "next/link": STUB, "@/lib/i18n/client": STUB, "@/lib/club": STUB,
  // the editor (a client component with next/dynamic): only its props are checked
  "@/components/Editor": STUB,
};
type Resolve = (spec: string, ctx: unknown, next: (spec: string, ctx: unknown) => unknown) => unknown;
const { registerHooks } = nodeModule as unknown as { registerHooks(h: { resolve: Resolve }): void };
registerHooks({
  resolve: (spec, ctx, next) => SWAP[spec] ? { url: SWAP[spec], shortCircuit: true } : next(spec, ctx),
});
process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
process.env.SUPER_ADMIN = "olof";
delete process.env.SUPER_ADMIN_TOTP; // local dev: no code (operatorConfig)
delete process.env.DATABASE_URL;
delete process.env.APP_PASSWORD;

type Jar = Map<string, string>;
let jar: Jar;
let users: typeof import("../src/lib/users");
let session: typeof import("../src/lib/session");
let auth: typeof import("../src/lib/auth");
let pf: typeof import("../src/lib/platform");
let access: typeof import("../src/lib/access");
let plansLib: typeof import("../src/lib/plans");
let lib: typeof import("../src/lib/store");
let invites: typeof import("../src/lib/invites");
let flags: typeof import("../src/lib/accountflags");
let plog: typeof import("../src/lib/platformlog");
let u: import("../src/lib/users").UserStore;
let B: string; // a second team
let PLAY: string; // one of B's plays
const PASS = "rätt häst batteri";

before(async () => {
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-platform-pages-")));
  ({ jar } = (await import(SHIM)) as { jar: Jar });
  users = await import("../src/lib/users");
  session = await import("../src/lib/session");
  auth = await import("../src/lib/auth");
  pf = await import("../src/lib/platform");
  access = await import("../src/lib/access");
  plansLib = await import("../src/lib/plans");
  lib = await import("../src/lib/store");
  invites = await import("../src/lib/invites");
  flags = await import("../src/lib/accountflags");
  plog = await import("../src/lib/platformlog");
  u = await users.usersReady();
  const hash = await users.hashPassword(PASS);
  await u.add("olof", hash, users.OPERATOR);
  await u.add("anna", hash, "admin", "first");
  const club = await u.createClub("Andra BK");
  B = (await u.createTeam({ name: "Andra laget", clubId: club })).id;
  await u.add("bea", hash, "admin", B);
  await u.add("bo", hash, "admin", B);
  const { newPlayData } = await import("../src/lib/play");
  PLAY = (await lib.store(B).create("B-spel", newPlayData())).id;
});

/* ---------- cookies ---------- */
const clear = () => jar.clear();
async function asCoach(name: string) {
  clear();
  jar.set(session.COOKIE, await session.makeToken(name, (await u.account(name))!.version));
}
async function asOperator() {
  clear();
  jar.set(pf.PLATFORM_COOKIE, pf.makePlatformToken("olof", (await u.account("olof"))!.version));
}
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const json = (method: string, body?: unknown) =>
  new Request("http://localhost:3000/api/x", { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
/** The digest of what a page threw (notFound, redirect), or "" if it returned. */
async function thrown(fn: () => unknown) {
  try { await fn(); return ""; } catch (e) { return String((e as { digest?: string }).digest ?? e); }
}
const NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";

/* ---------- Gratis and Premium ---------- */

test("Gratis: every write works as before; Premium's routes (presentation, the phone remote) are refused", async () => {
  const plays = await import("../src/app/api/plays/route");
  const one = await import("../src/app/api/plays/[id]/route");
  const share = await import("../src/app/api/plays/[id]/share/route");
  const tags = await import("../src/app/api/plays/[id]/tags/route");
  const lineup = await import("../src/app/uppstallning/actions");
  const konton = await import("../src/app/konton/actions");
  const remote = await import("../src/app/api/fjarr/route");
  const remoteCode = await import("../src/app/api/fjarr/[code]/route");
  const present = (await import("../src/app/presentera/[id]/page")).default;
  const spel = (await import("../src/app/spel/[id]/page")).default;
  assert.deepEqual(await access.teamPlan(B), access.DEFAULT_PLAN);
  assert.equal(await access.hasPremium(B), false);
  await asCoach("bea");
  const data = (await lib.store(B).get(PLAY))!;
  // the free tier: create, save, share, tag, lineup, invite: all as before
  assert.equal((await plays.POST(json("POST", {}))).status, 201);
  assert.equal((await one.PUT(json("PUT", { ...data, name: "Ändrat", rev: data.revision }), ctx({ id: PLAY }))).status, 200);
  assert.equal((await share.POST(json("POST"), ctx({ id: PLAY }))).status, 200);
  assert.equal((await tags.PUT(json("PUT", { tags: ["hörna"] }), ctx({ id: PLAY }))).status, 200);
  assert.deepEqual(await lineup.saveLineup((await import("../src/lib/lineup")).defaultLineup()), { ok: true });
  assert.equal((await konton.createInvite())?.ok, true);
  // Premium: the editor gets premium=false, /presentera sends to /premium, the remote's API answers 403
  // the page's children: the editor and the offline copy (KeepPlay); both get the plan
  type El = { props: { children: { props: { premium: boolean } }[] } };
  const el = (await spel({ params: Promise.resolve({ id: PLAY }), searchParams: Promise.resolve({}) })) as El;
  assert.deepEqual(el.props.children.map(c => c.props.premium), [false, false]);
  assert.match(decodeURIComponent(await thrown(() => present({ params: Promise.resolve({ id: PLAY }), searchParams: Promise.resolve({}) }))), /;\/premium;/);
  const open = await remote.POST(json("POST", { playId: PLAY }));
  assert.equal(open.status, 403);
  assert.deepEqual(await open.json(), { error: "premium" });
  assert.equal((await remoteCode.GET(json("GET"), ctx({ code: "1234" }))).status, 403);

  // with Premium (the operator's trial): the same requests are let through
  await plansLib.plans().set(B, { status: "trial", ends: access.addDays(access.todayIn(), 10) }, "olof", "trial");
  assert.equal(await access.hasPremium(B), true);
  const el2 = (await spel({ params: Promise.resolve({ id: PLAY }), searchParams: Promise.resolve({}) })) as El;
  assert.deepEqual(el2.props.children.map(c => c.props.premium), [true, true]);
  assert.equal(await thrown(() => present({ params: Promise.resolve({ id: PLAY }), searchParams: Promise.resolve({}) })), "");
  const made = await remote.POST(json("POST", { playId: PLAY }));
  assert.equal(made.status, 201);
  const { code } = await made.json() as { code: string };
  assert.equal((await remoteCode.GET(json("GET"), ctx({ code }))).status, 200);
  // premium runs out while the remote is open: refused from then on
  await plansLib.plans().set(B, { status: "basic", ends: null }, "olof", "basic");
  assert.equal((await remoteCode.GET(json("GET"), ctx({ code }))).status, 403);
  clear();
});

test("/premium: open to visitors; a coach sees his team's plan; without Stripe keys the button is off and the action says so", async () => {
  const page = (await import("../src/app/premium/page")).default;
  const actions = await import("../src/app/premium/actions");
  const { sv } = await import("../src/lib/i18n/sv");
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_PRICE_ID;
  const render = async () => JSON.stringify(await page({ params: Promise.resolve({}), searchParams: Promise.resolve({}) }));
  clear();
  assert.ok((await render()).includes(sv.premium.visitor.slice(0, 20)));
  await asCoach("bea");
  const html = await render();
  assert.ok(html.includes(sv.premium.state.basic));
  assert.ok(html.includes(sv.premium.notSetUp));
  assert.ok(html.includes(sv.premium.unlimitedName) && html.includes(sv.premium.unlimitedPrice(149)));
  assert.equal(await actions.choose("premium"), sv.premium.notSetUp);
  assert.equal(await actions.choose("premium_unlimited"), sv.premium.notSetUp);
  assert.equal(await actions.manage(), sv.premium.notSetUp);
  // keys set but no Obegränsad price: that one is refused before Stripe is called; a bad tier too
  process.env.STRIPE_SECRET_KEY = "sk_test_x";
  process.env.STRIPE_PRICE_ID = "price_p";
  assert.equal(await actions.choose("premium_unlimited"), sv.premium.notSetUp);
  assert.equal(await actions.choose("gold"), sv.premium.notSetUp);
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_PRICE_ID;
  // signed out: only reads
  clear();
  assert.equal(await actions.choose("premium"), sv.premium.onlyCoach);
  clear();
});

test("/premium: never a second subscription; the customer made once; Stripe Tax at Checkout; a tier switch keeps tax and the metered item", async () => {
  const actions = await import("../src/app/premium/actions");
  const { sv } = await import("../src/lib/i18n/sv");
  process.env.STRIPE_SECRET_KEY = "sk_test_x";
  process.env.STRIPE_PRICE_ID = "price_p";
  process.env.STRIPE_PRICE_ID_UNLIMITED = "price_u";
  process.env.STRIPE_PRICE_ID_AI_OVERAGE = "price_ai";
  type Call = { method: string; path: string; body: Record<string, string>; idem: string | null };
  const calls: Call[] = [];
  let live: { id: string; status: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const path = String(url).replace("https://api.stripe.com/v1/", "");
    const h = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ method: init?.method ?? "GET", path, body: Object.fromEntries(new URLSearchParams(String(init?.body ?? ""))), idem: h["idempotency-key"] ?? null });
    const ok = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
    if (path === "customers") return ok({ id: "cus_new" });
    if (path.startsWith("subscriptions?")) return ok({ data: [...live, { id: "sub_dead", status: "canceled" }] });
    if (path.startsWith("checkout/sessions?")) return ok({ data: [{ id: "cs_old" }] });
    if (path.endsWith("/expire")) return ok({ id: "cs_old" });
    if (path === "checkout/sessions") return ok({ url: "https://checkout.stripe.com/c/new" });
    if (path === "billing_portal/sessions") return ok({ url: "https://billing.stripe.com/p/portal" });
    if (path === "subscriptions/sub_run" && (init?.method ?? "GET") === "GET")
      return ok({ id: "sub_run", items: { data: [{ id: "si_base", price: { id: "price_p" } }, { id: "si_ai", price: { id: "price_ai" } }] } });
    if (path === "subscriptions/sub_run") return ok({ id: "sub_run" });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const paths = () => calls.map(c => `${c.method} ${c.path.split("?")[0]}`);
  const P = plansLib.plans();
  try {
    await asCoach("bea");
    // no customer yet: made once (idempotent per team) and stored; open sessions expired; Checkout with tax
    assert.match(decodeURIComponent(await thrown(() => actions.choose("premium"))), /checkout\.stripe\.com\/c\/new/);
    assert.deepEqual(paths(), ["POST customers", "GET subscriptions", "GET checkout/sessions", "POST checkout/sessions/cs_old/expire", "POST checkout/sessions"]);
    assert.equal(calls[0].idem, `lovtac-customer-${B}`);
    assert.equal(calls[0].body["metadata[team]"], B);
    assert.equal((await P.get(B))!.stripe.customer, "cus_new");
    const co = calls[4].body;
    assert.deepEqual([co.customer, co.client_reference_id, co["automatic_tax[enabled]"], co.billing_address_collection, co["tax_id_collection[enabled]"], co["customer_update[address]"], co["customer_update[name]"]],
      ["cus_new", B, "true", "required", "true", "auto", "auto"]);
    assert.deepEqual([co["line_items[0][price]"], co["line_items[0][quantity]"], co["line_items[1][price]"], co["line_items[1][quantity]"]], ["price_p", "1", "price_ai", undefined]);
    // a second tab: the same customer, no new one; its older session is expired again
    calls.length = 0;
    await thrown(() => actions.choose("premium_unlimited"));
    assert.deepEqual(paths(), ["GET subscriptions", "GET checkout/sessions", "POST checkout/sessions/cs_old/expire", "POST checkout/sessions"]);
    assert.deepEqual([calls[3].body["line_items[0][price]"], calls[3].body["line_items[1][price]"]], ["price_u", undefined]);
    // paid, but the webhook hasn't arrived: Stripe lists a live subscription, so the portal, never a Checkout
    live = [{ id: "sub_run", status: "active" }];
    calls.length = 0;
    assert.match(decodeURIComponent(await thrown(() => actions.choose("premium"))), /billing\.stripe\.com/);
    assert.deepEqual(paths(), ["GET subscriptions", "POST billing_portal/sessions"]);
    // past_due after the grace (Gratis again, the subscription still Stripe's): the portal, from the stored row
    await P.applyStripe(B, { plan: { status: "past_due", ends: "2026-01-01" }, tier: "premium", customer: "cus_new", subscription: "sub_run", eventAt: 10, eventId: "evt_10", reason: "test" });
    assert.equal(await access.hasPremium(B), false);
    live = [];
    calls.length = 0;
    assert.match(decodeURIComponent(await thrown(() => actions.choose("premium"))), /billing\.stripe\.com/);
    assert.deepEqual(paths(), ["POST billing_portal/sessions"]);
    // running Premium, Obegränsad chosen: the subscription is switched, tax kept, the metered item kept (its usage is billed)
    await P.applyStripe(B, { plan: { status: "premium", ends: null }, tier: "premium", customer: null, subscription: null, eventAt: 11, eventId: "evt_11", reason: "test" });
    calls.length = 0;
    assert.equal(await actions.choose("premium_unlimited"), sv.premium.switched);
    assert.deepEqual(paths(), ["GET subscriptions/sub_run", "POST subscriptions/sub_run"]);
    const sw = calls[1].body;
    assert.deepEqual([sw["items[0][id]"], sw["items[0][price]"], sw["automatic_tax[enabled]"], sw.proration_behavior, sw["metadata[tier]"]],
      ["si_base", "price_u", "true", "create_prorations", "premium_unlimited"]);
    assert.ok(!Object.keys(sw).some(k => k.startsWith("items[1]")), "the metered item is neither deleted nor added again");
    // the same tier: the portal
    calls.length = 0;
    await thrown(() => actions.choose("premium"));
    assert.deepEqual(paths(), ["POST billing_portal/sessions"]);
  } finally {
    globalThis.fetch = realFetch;
    for (const k of ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID", "STRIPE_PRICE_ID_UNLIMITED", "STRIPE_PRICE_ID_AI_OVERAGE"]) delete process.env[k];
    await P.set(B, { status: "basic", ends: null }, "olof", "test");
    clear();
  }
});

/* ---------- /platform: operator only ---------- */

test("/platform's pages and CSV answer 404 unless the operator is signed in", async () => {
  const team = (await import("../src/app/platform/lag/[id]/page")).default;
  const accounts = (await import("../src/app/platform/konton/page")).default;
  const log = (await import("../src/app/platform/logg/page")).default;
  const csv = await import("../src/app/platform/logg/csv/route");
  const rest = (await import("../src/app/platform/[...rest]/page")).default;
  const root = (await import("../src/app/platform/page")).default;
  const Gate = (await import("../src/components/Gate")).default;
  const sp = Promise.resolve({});
  const pages: [string, () => unknown][] = [
    ["lag", () => team({ params: Promise.resolve({ id: B }), searchParams: sp })],
    ["konton", () => accounts({ params: Promise.resolve({}), searchParams: sp })],
    ["logg", () => log({ params: Promise.resolve({}), searchParams: sp })],
  ];
  const stale = pf.makePlatformToken("olof", (await u.account("olof"))!.version - 1); // an ended session
  const jars: [string, () => Promise<void>][] = [
    ["signed out", async () => clear()],
    ["coach", () => asCoach("anna")],
    ["coaches' cookie for the operator", async () => { clear(); jar.set(session.COOKIE, await session.makeToken("olof", (await u.account("olof"))!.version)); }],
    ["ended platform session", async () => { clear(); jar.set(pf.PLATFORM_COOKIE, stale); }],
  ];
  for (const [who, set] of jars) {
    await set();
    for (const [name, page] of pages) assert.equal(await thrown(page), NOT_FOUND, `${name}, ${who}`);
    const r = await csv.GET(new Request("http://localhost:3000/platform/logg/csv"));
    assert.equal(r.status, 404, who);
    assert.equal(await r.text(), "Not Found");
    // the root shows only the sign-in form
    const el = (await root({ params: Promise.resolve({}), searchParams: sp })) as { type: unknown };
    assert.equal(el.type, Gate, who);
  }
  // the operator gets every page; an unknown team or path is still a 404
  await asOperator();
  for (const [name, page] of pages) assert.equal(await thrown(page), "", name);
  assert.equal(await thrown(() => team({ params: Promise.resolve({ id: "nope" }), searchParams: sp })), NOT_FOUND);
  assert.equal(await thrown(() => rest()), NOT_FOUND);
  assert.notEqual(((await root({ params: Promise.resolve({}), searchParams: sp })) as { type: unknown }).type, Gate);
  const r = await csv.GET(new Request("http://localhost:3000/platform/logg/csv?event=team-status"));
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /^text\/csv/);
  assert.match(r.headers.get("content-disposition") ?? "", /^attachment; filename="lovtac-logg-\d{4}-\d{2}-\d{2}\.csv"$/);
  const bytes = new Uint8Array(await r.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]); // the BOM
  const text = new TextDecoder().decode(bytes); // (drops the BOM)
  assert.ok(text.startsWith("id,at,event,name,detail,ip_hash\r\n"));
  assert.ok(text.split("\r\n").slice(1, -1).every(l => l.includes('"team-status"')));
  clear();
});

test("/platform's actions do nothing without a platform session", async () => {
  const a = await import("../src/app/platform/actions");
  const plan = JSON.stringify(await plansLib.plans().get(B));
  const notes = (await plansLib.plans().notes(B)).length;
  const ver = (await u.account("bea"))!.version;
  const teams = (await import("../src/lib/platformdata")).teamList;
  const count = (await teams()).length;
  for (const set of [async () => clear(), () => asCoach("anna")]) {
    await set();
    await a.changeStatus(form({ team: B, do: "gift" }));
    await a.addNote(form({ team: B, body: "x" }));
    await a.accountAction(form({ name: "bea", do: "lock" }));
    await a.accountAction(form({ name: "bea", do: "logout" }));
    assert.equal(await a.createTeamInvite(null, form({ team: B })), null);
    assert.equal(await a.createTeam(null, form({ team: "Nytt", clubName: "Ny klubb" })), null);
  }
  assert.equal(JSON.stringify(await plansLib.plans().get(B)), plan);
  assert.equal((await plansLib.plans().notes(B)).length, notes);
  assert.equal((await u.account("bea"))!.version, ver);
  assert.equal(await flags.accountFlags().locked("bea"), false);
  assert.equal((await teams()).length, count);
  clear();
});

test("operator: status changes keep a history, a new team starts on Gratis, an invite is made; all logged", async () => {
  const a = await import("../src/app/platform/actions");
  await asOperator();
  const today = access.todayIn();
  // back to the team's page; a refused change says why there (?fel=)
  const page = (q = "") => `/platform/lag/${encodeURIComponent(B)}${q}`;
  const status = async (o: Record<string, string>) => decodeURIComponent(await thrown(() => a.changeStatus(form(o))));
  assert.ok((await status({ team: B, do: "trial", date: "2027-06-30" })).includes(page() + ";"));
  assert.deepEqual(await access.teamPlan(B), { status: "trial", ends: "2027-06-30" });
  assert.ok((await status({ team: B, do: "trial", date: "30 juni" })).includes(page("?fel=invalid"))); // not a date: nothing
  assert.ok((await status({ team: B, do: "trial", date: access.addDays(today, -1) })).includes(page("?fel=past")));
  assert.equal(await status({ team: "nope", do: "basic" }), ""); // no such team: nothing
  assert.ok((await status({ team: B, do: "extend", days: "7" })).includes(page() + ";"));
  assert.deepEqual(await access.teamPlan(B), { status: "trial", ends: "2027-07-07" });
  assert.ok((await status({ team: B, do: "gift" })).includes(page() + ";"));
  assert.deepEqual(await access.teamPlan(B), { status: "gift", ends: null });
  assert.ok((await status({ team: B, do: "extend", days: "7" })).includes(page("?fel=noEnd")));
  assert.ok((await status({ team: B, do: "end" })).includes(page("?fel=invalid"))); // an old action
  assert.ok((await status({ team: B, do: "basic" })).includes(page() + ";"));
  assert.deepEqual(await access.teamPlan(B), access.DEFAULT_PLAN);
  const h = await plansLib.plans().history(B);
  assert.deepEqual(h.slice(0, 4).map(x => [x.status, x.reason, x.by]), [["basic", "basic", "olof"], ["gift", "gift", "olof"], ["trial", "extend", "olof"], ["trial", "trial", "olof"]]);
  await a.addNote(form({ team: B, body: "Ringde ordföranden" }));
  assert.equal((await plansLib.plans().notes(B))[0].body, "Ringde ordföranden");
  const inv = await a.createTeamInvite(null, form({ team: B }));
  assert.match(inv!.url, /\/inbjudan\/[A-Za-z0-9_-]{20,40}$/);
  assert.equal((await invites.invites().pending(B))[0].createdBy, "lovtac");
  // a new club and team: on Gratis (no status row), then to its page
  const went = await thrown(() => a.createTeam(null, form({ club: "new", clubName: "Tredje IF", team: "Damlaget" })));
  const id = /\/platform\/lag\/([^;]+)/.exec(decodeURIComponent(went))?.[1];
  assert.ok(id, went);
  assert.equal((await u.team(id!))?.name, "Damlaget");
  assert.equal(await plansLib.plans().get(id!), null);
  assert.deepEqual(await access.teamPlan(id!), access.DEFAULT_PLAN);
  assert.equal(await a.createTeam(null, form({ club: "no-such-club", team: "X" })), (await import("../src/lib/i18n/sv")).sv.platform.needClub);
  const events = (await plog.platformLog().recent(20)).map(e => e.event);
  for (const e of ["team-status", "team-note", "team-invite", "team-created"]) assert.ok(events.includes(e), e);
  assert.equal((await plog.platformLog().query({ event: "team-status" }, 50)).length, 4); // the refused ones wrote nothing
  clear();
});

test("operator: lock (no sign-in, sessions ended), unlock, log out everywhere; never the operator", async () => {
  const a = await import("../src/app/platform/actions");
  await asCoach("bo");
  const old = jar.get(session.COOKIE)!;
  await asOperator();
  await a.accountAction(form({ name: "bo", do: "lock" }));
  assert.equal(await flags.accountFlags().locked("bo"), true);
  // his session is gone, his password no longer signs in, and no new session is issued
  assert.equal(await auth.sessionUser(await session.checkToken(old), u), null);
  assert.equal(await auth.coachLogin(u, "bo", PASS), null);
  clear();
  assert.equal(await auth.startSession("bo", (await u.account("bo"))!.version), false);
  assert.equal(jar.has(session.COOKIE), false);
  // unlocked: he signs in again (his old session stays ended), and the sign-in is recorded
  await asOperator();
  await a.accountAction(form({ name: "bo", do: "unlock" }));
  assert.equal((await auth.coachLogin(u, "bo", PASS))?.role, "admin");
  assert.equal(await auth.sessionUser(await session.checkToken(old), u), null);
  clear();
  assert.equal(await auth.startSession("bo", (await u.account("bo"))!.version), true);
  assert.ok(jar.has(session.COOKIE));
  assert.ok((await flags.accountFlags().all()).get("bo")?.lastLogin);
  // log out everywhere: the session just made is refused
  const now = jar.get(session.COOKIE)!;
  assert.ok(await auth.sessionUser(await session.checkToken(now), u));
  await asOperator();
  await a.accountAction(form({ name: "bo", do: "logout" }));
  assert.equal(await auth.sessionUser(await session.checkToken(now), u), null);
  // the operator can't be locked or logged out from here
  const opVer = (await u.account("olof"))!.version;
  await a.accountAction(form({ name: "olof", do: "lock" }));
  await a.accountAction(form({ name: "olof", do: "logout" }));
  assert.equal(await flags.accountFlags().locked("olof"), false);
  assert.equal((await u.account("olof"))!.version, opVer);
  assert.equal(await flags.accountFlags().lock("olof"), false); // the store refuses it too
  // a locked team account: its link answers like a link that doesn't work (never "locked")
  await asCoach("anna");
  assert.equal((await (await import("../src/app/konton/actions")).teamLogin(null, form({ do: "open" })))?.ok, true);
  const teamAcc = (await u.teamAccount("first"))!.name;
  assert.equal(await flags.accountFlags().lock(teamAcc), true);
  clear();
  const { joinTeam } = await import("../src/app/login/actions");
  const { sv } = await import("../src/lib/i18n/sv");
  assert.equal(await joinTeam(null, form({ token: (await u.teamLink("first"))! })), sv.errors.teamLinkInvalid);
  assert.equal(jar.has(session.COOKIE), false);
  await flags.accountFlags().unlock(teamAcc);
  const log = await plog.platformLog().query({ name: "bo" }, 10);
  assert.deepEqual(log.map(e => e.event), ["account-logout-all", "account-unlock", "account-lock"]);
  clear();
});

test("the first team gets Fri premium without an end, once; a status set later is kept", async () => {
  const F = "first";
  assert.deepEqual(await access.teamPlan(F), { status: "gift", ends: null });
  assert.equal(await access.hasPremium(F), true);
  const firsts = async () => (await plansLib.plans().history(F)).filter(h => h.reason === "first-team").length;
  assert.equal(await firsts(), 1);
  await plansLib.planStore().get(F); // a second instance runs its init again
  assert.equal(await firsts(), 1);
  await plansLib.plans().set(F, { status: "trial", ends: "2030-01-01" }, "olof", "trial");
  await plansLib.planStore().all();
  assert.deepEqual(await access.teamPlan(F), { status: "trial", ends: "2030-01-01" });
  await plansLib.plans().set(F, { status: "gift", ends: null }, "olof", "gift");
});
