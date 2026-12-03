import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as nodeModule from "node:module";

/* The routes, server actions and pages themselves on the file store, called directly:
   next/headers and next/cache are swapped for test/support/next-request.mjs, whose cookie
   jar stands in for the browser's.
   - a team without valid access: every write of its data is refused (402 from the API, a
     message from a server action), nothing changes, and opening plays and commenting work;
   - /platform's pages and CSV: 404 unless the operator is signed in;
   - its actions: nothing without a platform session; status, invite, new team, lock/unlock,
     log out everywhere, each in the audit log;
   - the first team's free access, once. */
const SHIM = new URL("./support/next-request.mjs", import.meta.url).href;
// pages are called, never rendered: client modules (next/link, the client i18n context) are
// stubbed, and next/navigation is its server build, as Next resolves it for server code
const STUB = new URL("./support/client-stub.mjs", import.meta.url).href;
const NAV = new URL("../node_modules/next/dist/client/components/navigation.react-server.js", import.meta.url).href;
const SWAP: Record<string, string> = {
  "next/headers": SHIM, "next/cache": SHIM, "next/navigation": NAV,
  "next/link": STUB, "@/lib/i18n/client": STUB, "@/lib/club": STUB,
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

/* ---------- read-only ---------- */

test("a team without valid access: every write route and action refuses, nothing changes; watching and comments work", async () => {
  const plays = await import("../src/app/api/plays/route");
  const one = await import("../src/app/api/plays/[id]/route");
  const share = await import("../src/app/api/plays/[id]/share/route");
  const tags = await import("../src/app/api/plays/[id]/tags/route");
  const comments = await import("../src/app/api/plays/[id]/comments/route");
  const lineup = await import("../src/app/uppstallning/actions");
  const konton = await import("../src/app/konton/actions");
  const { readLineup } = await import("../src/lib/lineupStore");
  await plansLib.plans().set(B, { status: "ended", ends: null }, "olof", "end");
  assert.equal(await access.readOnlyTeam(B), true);
  await asCoach("bea");
  const before = JSON.stringify(await lib.store(B).list());
  const data = (await lib.store(B).get(PLAY))!;

  assert.equal((await plays.POST(json("POST", {}))).status, access.READ_ONLY_STATUS);
  assert.equal((await plays.POST(json("POST", { copyOf: PLAY }))).status, 402);
  const put = await one.PUT(json("PUT", { ...data, name: "Ändrat", rev: data.revision }), ctx({ id: PLAY }));
  assert.equal(put.status, 402);
  assert.deepEqual(await put.json(), { error: "read-only" });
  assert.equal((await one.DELETE(json("DELETE"), ctx({ id: PLAY }))).status, 402);
  assert.equal((await share.POST(json("POST"), ctx({ id: PLAY }))).status, 402);
  assert.equal((await tags.PUT(json("PUT", { tags: ["hörna"] }), ctx({ id: PLAY }))).status, 402);
  const ro = (await import("../src/lib/i18n/sv")).sv.access.readOnlyAction;
  assert.deepEqual(await lineup.saveLineup({ players: [] }), { ok: false, msg: ro });
  assert.deepEqual(await konton.createInvite(), { ok: false, msg: ro });
  assert.deepEqual(await konton.teamLogin(null, form({ do: "open" })), { ok: false, msg: ro });
  // a new link or closing only takes access away: allowed (here no team login is open)
  assert.notDeepEqual(await konton.teamLogin(null, form({ do: "renew" })), { ok: false, msg: ro });
  assert.equal((await konton.teamLogin(null, form({ do: "close" })))?.ok, true);
  assert.deepEqual(await konton.setTeamName(null, form({ name: "Nytt namn" })), { ok: false, msg: ro });
  assert.deepEqual(await konton.removeAccount(null, form({ name: "bo" })), { ok: false, msg: ro }); // another trainer
  assert.ok(await u.account("bo"));
  assert.equal(await u.teamName(B), "Andra laget");
  assert.deepEqual(await konton.shareWithTeam(null, form({ play: PLAY })), { ok: false, msg: ro });
  // nothing changed
  assert.equal(JSON.stringify(await lib.store(B).list()), before);
  assert.equal((await lib.store(B).get(PLAY))!.shareToken ?? null, null);
  assert.equal(await readLineup(B), null);
  assert.deepEqual(await invites.invites().pending(B), []);
  assert.equal(await u.teamLink(B), null);
  assert.deepEqual(await u.teamPlays(B), []);
  // still allowed: open a play, comment, revoke a share link
  assert.equal((await one.GET(json("GET"), ctx({ id: PLAY }))).status, 200);
  assert.equal((await comments.POST(json("POST", { body: "Bra spel" }), ctx({ id: PLAY }))).status, 201);
  assert.equal((await share.DELETE(json("DELETE"), ctx({ id: PLAY }))).status, 204);

  // the first team is untouched by B's status
  await asCoach("anna");
  assert.equal((await plays.POST(json("POST", {}))).status, 201);

  // access back (a trial): the same requests work again
  await plansLib.plans().set(B, { status: "trial", ends: access.addDays(access.todayIn(), 10) }, "olof", "trial-date");
  await asCoach("bea");
  assert.equal((await one.PUT(json("PUT", { ...data, name: "Ändrat", rev: data.revision }), ctx({ id: PLAY }))).status, 200);
  assert.equal((await tags.PUT(json("PUT", { tags: ["hörna"] }), ctx({ id: PLAY }))).status, 200);
  assert.deepEqual(await lineup.saveLineup((await import("../src/lib/lineup")).defaultLineup()), { ok: true });
  assert.equal((await konton.createInvite())?.ok, true);
  clear();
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
    await a.changeStatus(form({ team: B, do: "end" }));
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

test("operator: status changes keep a history, a new team starts on a trial, an invite is made; all logged", async () => {
  const a = await import("../src/app/platform/actions");
  await asOperator();
  const today = access.todayIn();
  // back to the team's page; a refused change says why there (?fel=)
  const page = (q = "") => `/platform/lag/${encodeURIComponent(B)}${q}`;
  const status = async (o: Record<string, string>) => decodeURIComponent(await thrown(() => a.changeStatus(form(o))));
  assert.ok((await status({ team: B, do: "paid", date: "2027-06-30" })).includes(page() + ";"));
  assert.deepEqual(await access.teamPlan(B), { status: "paid", ends: "2027-06-30" });
  assert.ok((await status({ team: B, do: "paid", date: "30 juni" })).includes(page("?fel=invalid"))); // not a date: nothing
  assert.ok((await status({ team: B, do: "paid", date: access.addDays(today, -1) })).includes(page("?fel=past")));
  assert.equal(await status({ team: "nope", do: "end" }), ""); // no such team: nothing
  assert.ok((await status({ team: B, do: "due" })).includes(page() + ";"));
  assert.deepEqual(await access.teamPlan(B), { status: "due", ends: access.addDays(today, access.GRACE_DAYS) });
  assert.ok((await status({ team: B, do: "due" })).includes(page("?fel=alreadyDue"))); // the grace doesn't restart
  assert.deepEqual(await access.teamPlan(B), { status: "due", ends: access.addDays(today, access.GRACE_DAYS) });
  assert.equal((await access.teamAccess(B)).banner, "due");
  const h = await plansLib.plans().history(B);
  assert.deepEqual(h.slice(0, 2).map(x => [x.status, x.reason, x.by]), [["due", "due", "olof"], ["paid", "paid", "olof"]]);
  await a.addNote(form({ team: B, body: "Ringde ordföranden" }));
  assert.equal((await plansLib.plans().notes(B))[0].body, "Ringde ordföranden");
  const inv = await a.createTeamInvite(null, form({ team: B }));
  assert.match(inv!.url, /\/inbjudan\/[A-Za-z0-9_-]{20,40}$/);
  assert.equal((await invites.invites().pending(B))[0].createdBy, "lovtac");
  // a new club and team: on a 30-day trial, then to its page
  const went = await thrown(() => a.createTeam(null, form({ club: "new", clubName: "Tredje IF", team: "Damlaget" })));
  const id = /\/platform\/lag\/([^;]+)/.exec(decodeURIComponent(went))?.[1];
  assert.ok(id, went);
  assert.equal((await u.team(id!))?.name, "Damlaget");
  assert.deepEqual(await access.teamPlan(id!), { status: "trial", ends: access.addDays(today, access.TRIAL_DAYS) });
  assert.equal(await a.createTeam(null, form({ club: "no-such-club", team: "X" })), (await import("../src/lib/i18n/sv")).sv.platform.needClub);
  const events = (await plog.platformLog().recent(20)).map(e => e.event);
  for (const e of ["team-status", "team-note", "team-invite", "team-created"]) assert.ok(events.includes(e), e);
  assert.equal((await plog.platformLog().query({ event: "team-status" }, 50)).length, 2); // the refused ones wrote nothing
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

test("the first team gets free access without an end, once; a status set later is kept", async () => {
  const F = "first";
  assert.deepEqual(await access.teamPlan(F), { status: "free", ends: null });
  assert.equal((await access.teamAccess(F)).write, true);
  const firsts = async () => (await plansLib.plans().history(F)).filter(h => h.reason === "first-team").length;
  assert.equal(await firsts(), 1);
  await plansLib.planStore().get(F); // a second instance runs its init again
  assert.equal(await firsts(), 1);
  await plansLib.plans().set(F, { status: "paid", ends: "2030-01-01" }, "olof", "paid");
  await plansLib.planStore().all();
  assert.deepEqual(await access.teamPlan(F), { status: "paid", ends: "2030-01-01" });
  await plansLib.plans().set(F, { status: "free", ends: null }, "olof", "free");
});
