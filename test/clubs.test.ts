import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as nodeModule from "node:module";

/* Clubs that pay for their teams (#60) on the file store, Stripe's API stubbed:
   - the request to become club admin: a confirmed address, one pending, rate-limited; the
     club's admins first, the operator when there are none or after 7 days; the operator's
     verification link: hashed, one use, 7 days; everything in platform_log;
   - who may act on /klubb: a coach who isn't club admin, another club's admin, the team
     account and the operator are all refused, by every action;
   - licences: never more per tier than bought; move; the last admin stays;
   - Stripe: the club's webhook events (quantities, order, once, lowered → newest dropped),
     buying by invoice and card, changing numbers, a team's own subscription ended with credit;
   - Premium from a club licence, the operator's gift still winning, AI overage on the club. */
const SHIM = new URL("./support/next-request.mjs", import.meta.url).href;
const NAV = new URL("../node_modules/next/dist/client/components/navigation.react-server.js", import.meta.url).href;
const SWAP: Record<string, string> = { "next/headers": SHIM, "next/cache": SHIM, "next/navigation": NAV };
type Resolve = (spec: string, ctx: unknown, next: (spec: string, ctx: unknown) => unknown) => unknown;
const { registerHooks } = nodeModule as unknown as { registerHooks(h: { resolve: Resolve }): void };
registerHooks({ resolve: (spec, ctx, next) => SWAP[spec] ? { url: SWAP[spec], shortCircuit: true } : next(spec, ctx) });
process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
process.env.SUPER_ADMIN = "olof";
delete process.env.SUPER_ADMIN_TOTP;
delete process.env.DATABASE_URL;
delete process.env.APP_PASSWORD;
const SECRET = "whsec_test_club";

type Jar = Map<string, string>;
let jar: Jar;
let users: typeof import("../src/lib/users");
let session: typeof import("../src/lib/session");
let pf: typeof import("../src/lib/platform");
let A: typeof import("../src/lib/access");
let P: typeof import("../src/lib/plans");
let CL: typeof import("../src/lib/clubs");
let CA: typeof import("../src/lib/clubadmin");
let L: typeof import("../src/lib/platformlog");
let act: typeof import("../src/app/klubb/actions");
let hook: typeof import("../src/app/api/stripe/webhook/route");
let u: import("../src/lib/users").UserStore;
const F = "first"; // the first team, in the first club
let A2: string; // a second team in the first club
let B: string; // a team in another club
let CB: string; // that club

type Sent = { kind: string; to?: string; token?: string; status?: string; admins?: string[] };
const mails: Sent[] = [];
const recorder: import("../src/lib/clubadmin").ClubMails = {
  async request(_r, o) { mails.push({ kind: "request", admins: o.admins }); },
  async decision(r, o) { mails.push({ kind: "decision", to: o.to, status: r.status }); },
  async verify(to, token) { mails.push({ kind: "verify", to, token }); },
  async added(to) { mails.push({ kind: "added", to }); },
};

before(async () => {
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-clubs-")));
  ({ jar } = (await import(SHIM)) as { jar: Jar });
  users = await import("../src/lib/users");
  session = await import("../src/lib/session");
  pf = await import("../src/lib/platform");
  A = await import("../src/lib/access");
  P = await import("../src/lib/plans");
  CL = await import("../src/lib/clubs");
  CA = await import("../src/lib/clubadmin");
  L = await import("../src/lib/platformlog");
  act = await import("../src/app/klubb/actions");
  hook = await import("../src/app/api/stripe/webhook/route");
  u = await users.usersReady();
  const hash = await users.hashPassword("rätt häst batteri");
  await u.add("olof", hash, users.OPERATOR);
  await u.add("anna", hash, "admin", F);
  await u.add("laget", hash, "team");
  A2 = (await u.createTeam({ name: "P14", clubId: "first" })).id;
  await u.add("alva", hash, "admin", A2);
  await u.add("arne", hash, "admin", A2);
  CB = await u.createClub("Andra BK");
  B = (await u.createTeam({ name: "Andra laget", clubId: CB })).id;
  await u.add("bea", hash, "admin", B);
  for (const n of ["anna", "alva", "arne", "bea"]) await u.setConfirmedEmail(n, `${n}@exempel.se`);
});
beforeEach(() => {
  mails.length = 0;
  process.env.STRIPE_SECRET_KEY = "sk_test_k";
  process.env.STRIPE_PRICE_ID = "price_p";
  process.env.STRIPE_PRICE_ID_UNLIMITED = "price_u";
  process.env.STRIPE_PRICE_ID_AI_OVERAGE = "price_ai";
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
});

/** The request form's fields. */
const REQ = { role: "coach", phone: "070-123 45 67", note: "" };
const me = async (name: string) => ({ name, role: (await u.account(name))!.role, team: (await u.teamOf(name))! });
async function asCoach(name: string) {
  jar.clear();
  jar.set(session.COOKIE, await session.makeToken(name, (await u.account(name))!.version));
}
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
async function thrown(fn: () => unknown) {
  try { await fn(); return ""; } catch (e) { return String((e as { digest?: string }).digest ?? e); }
}
let at = 1_800_000_000;
/** Club billing as the webhook would store it. */
const bill = (club: string, qty: { premium: number; premium_unlimited: number }, status = "premium", sub = "sub_" + club) =>
  CL.clubs().applyStripe(club, { plan: { status: status as never, ends: status === "past_due" ? "2099-01-01" : null }, qty, collection: "card", customer: "cus_" + club, subscription: sub, eventAt: ++at, eventId: `evt_${at}`, reason: "test" });
const clubFile = () => join(process.cwd(), ".data", "clubs.json");

/* ---------- the request ---------- */

test("request: a confirmed address, one pending at a time, rate-limited; never a team account; the operator is told", async () => {
  // no confirmed address: nothing is stored
  await u.add("ada", await users.hashPassword("rätt häst batteri"), "admin", A2);
  assert.equal(await CA.requestClubAdmin(await me("ada"), REQ, "sv", recorder, null, "Ada"), "noEmail");
  assert.equal((await CL.clubs().requests({ name: "ada" })).length, 0);
  // a team account is no coach
  assert.equal(await CA.requestClubAdmin({ name: "laget", role: "team", team: F }, REQ, "sv", recorder, null, "Laget"), "notCoach");
  // the form's role and phone are required and checked
  assert.equal(await CA.requestClubAdmin(await me("alva"), { ...REQ, role: "kung" }, "sv", recorder, null, "Alva"), "badRole");
  assert.equal(await CA.requestClubAdmin(await me("alva"), { ...REQ, phone: "ring mig" }, "sv", recorder, null, "Alva"), "badPhone");
  assert.equal(await CA.requestClubAdmin(await me("alva"), { ...REQ, phone: "123" }, "sv", recorder, null, "Alva"), "badPhone");
  assert.equal((await CL.clubs().requests({ name: "alva" })).length, 0);
  // a coach with a confirmed address: one request, its note cleaned and capped
  assert.equal(await CA.requestClubAdmin(await me("alva"), { ...REQ, role: "office", note: "  Kassör \u0007 i klubben " + "x".repeat(600) }, "en", recorder, "iphash", "Alva"), "sent");
  const [r] = await CL.clubs().requests({ name: "alva" });
  assert.deepEqual([r.club, r.status, r.email, r.locale, r.note!.length <= CL.MAX_REQUEST_NOTE, r.note!.includes("\u0007")], ["first", "pending", "alva@exempel.se", "en", true, false]);
  assert.deepEqual([r.role, r.phone], ["office", "070-123 45 67"]);
  assert.deepEqual(mails, [{ kind: "request", admins: [] }]); // no club admins yet: only the operator
  assert.equal(await CA.requestClubAdmin(await me("alva"), REQ, "sv", recorder, null, "Alva"), "pending");
  // rate-limited per coach: REQUESTS_PER_DAY a day
  await u.add("axel", await users.hashPassword("rätt häst batteri"), "admin", A2);
  await u.setConfirmedEmail("axel", "axel@exempel.se");
  for (let i = 0; i < CA.REQUESTS_PER_DAY; i++) {
    assert.equal(await CA.requestClubAdmin(await me("axel"), REQ, "sv", recorder, null, "Axel"), "sent");
    const mine = (await CL.clubs().requests({ name: "axel", status: "pending" }))[0];
    await CA.decideRequest(mine.id, false, { kind: "operator", name: "olof" }, recorder, null);
  }
  assert.equal(await CA.requestClubAdmin(await me("axel"), REQ, "sv", recorder, null, "Axel"), "tooMany");
  // the log has the request
  const log = await L.platformLog().query({ event: "club-request" }, 10);
  assert.ok(log.some(e => e.name === "alva" && e.detail?.club === "first"));
  // the operator's address: only when OPERATOR_EMAIL is set and valid
  const M = await import("../src/lib/mail");
  assert.equal(M.operatorEmail({}), null);
  assert.equal(M.operatorEmail({ OPERATOR_EMAIL: "nej" }), null);
  assert.equal(M.operatorEmail({ OPERATOR_EMAIL: " Olof@Lovtac.se " }), "olof@lovtac.se");
  const { dictOf } = await import("../src/lib/i18n");
  const mail = M.clubRequestMail(dictOf("sv"), "olof@lovtac.se", { shown: "Alva", team: "P14", club: "Surte BK", role: "office", phone: "070-123 45 67" }, "https://lovtac.se/platform/klubbar", true);
  assert.match(mail.text, /Alva, tränare i P14/);
  assert.match(mail.text, /Roll i klubben: Kansli\. Telefon: 070-123 45 67\./);
  assert.match(mail.text, /https:\/\/lovtac\.se\/platform\/klubbar/);
});

test("request: the operator decides when the club has no admins; approving makes him admin; then the club's admins decide first, the operator after 7 days", async () => {
  const C = CL.clubs();
  const r = (await C.requests({ name: "alva", status: "pending" }))[0];
  // a club admin of another club can't decide it
  await C.addAdmin(CB, "bea", "test");
  const bea = (await CA.clubAdminOf(await me("bea")))!;
  assert.equal(bea.club, CB);
  assert.equal(await CA.decideRequest(r.id, true, { kind: "admin", who: bea }, recorder, null), "forbidden");
  assert.equal(await CA.decideRequest(r.id, true, { kind: "operator", name: "olof" }, recorder, null), "ok");
  assert.equal(await C.isAdmin("first", "alva"), true);
  assert.deepEqual(mails.at(-1), { kind: "decision", to: "alva@exempel.se", status: "approved" });
  assert.equal(await CA.decideRequest(r.id, false, { kind: "operator", name: "olof" }, recorder, null), "missing"); // decided once
  // now the club has an admin: a new request is hers to decide, the operator waits
  assert.equal(await CA.requestClubAdmin(await me("anna"), REQ, "sv", recorder, null, "Anna"), "sent");
  assert.deepEqual(mails.at(-1), { kind: "request", admins: ["alva@exempel.se"] });
  const r2 = (await C.requests({ name: "anna", status: "pending" }))[0];
  assert.equal(await CA.decideRequest(r2.id, true, { kind: "operator", name: "olof" }, recorder, null), "wait");
  assert.equal(await CA.sendVerification(r2.id, "kansli@surtebk.se", "olof", recorder, null, async n => n), "wait");
  // after ADMIN_WINDOW_DAYS it is the operator's too
  const d = JSON.parse(readFileSync(clubFile(), "utf8"));
  d.requests.find((x: { id: string }) => x.id === r2.id).createdAt = new Date(Date.now() - 8 * 86400_000).toISOString();
  writeFileSync(clubFile(), JSON.stringify(d));
  assert.equal(CL.requestRoute((await C.request(r2.id))!, true), "operator");
  const alva = (await CA.clubAdminOf(await me("alva")))!;
  assert.equal(await CA.decideRequest(r2.id, true, { kind: "admin", who: alva }, recorder, null), "ok"); // the admins still may
  assert.equal(await C.isAdmin("first", "anna"), true);
  const log = await L.platformLog().query({ event: "club-decision" }, 10);
  assert.ok(log.some(e => e.name === "alva" && e.detail?.account === "anna" && e.detail?.how === "admin"));
});

test("verification: the club's address gets a one-time link (hashed, 7 days); its POST approves; used or expired, nothing", async () => {
  const C = CL.clubs();
  await u.add("bo", await users.hashPassword("rätt häst batteri"), "admin", B);
  await u.setConfirmedEmail("bo", "bo@andrabk.se");
  // a club with no admin: the operator's
  const CC = await u.createClub("Tredje IF");
  const T3 = (await u.createTeam({ name: "Tredje", clubId: CC })).id;
  await u.add("cia", await users.hashPassword("rätt häst batteri"), "admin", T3);
  await u.setConfirmedEmail("cia", "cia@gmail.com");
  assert.equal(await CA.requestClubAdmin(await me("cia"), REQ, "sv", recorder, null, "Cia"), "sent");
  const r = (await C.requests({ name: "cia", status: "pending" }))[0];
  assert.equal(await CA.sendVerification(r.id, "inte en adress", "olof", recorder, null, async n => n), "invalid");
  assert.equal(await CA.sendVerification(r.id, "Kansli@TredjeIF.se", "olof", recorder, "h", async n => n.toUpperCase()), "ok");
  const sent = mails.filter(m => m.kind === "verify");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "kansli@tredjeif.se");
  const token = sent[0].token!;
  assert.match(token, CL.VERIFY_TOKEN_RE);
  assert.equal(readFileSync(clubFile(), "utf8").includes(token), false); // only its hash is stored
  // opening it changes nothing
  assert.equal((await CA.verificationInfo(token))?.request.id, r.id);
  assert.equal((await C.request(r.id))!.status, "pending");
  // a second link ends the first
  assert.equal(await CA.sendVerification(r.id, "kansli@tredjeif.se", "olof", recorder, "h", async n => n), "ok");
  const token2 = mails.filter(m => m.kind === "verify").at(-1)!.token!;
  assert.equal(await CA.verificationInfo(token), null);
  assert.deepEqual(await CA.confirmVerification(token, "ip1", recorder), { ok: false });
  // the POST: approved, the coach told, logged; the link works once
  const ok = await CA.confirmVerification(token2, "ip1", recorder);
  assert.equal(ok.ok, true);
  assert.equal(await C.isAdmin(CC, "cia"), true);
  assert.equal((await C.request(r.id))!.how, "verify");
  assert.deepEqual(mails.at(-1), { kind: "decision", to: "cia@gmail.com", status: "approved" });
  assert.deepEqual(await CA.confirmVerification(token2, "ip1", recorder), { ok: false });
  assert.ok((await L.platformLog().query({ event: "club-verified" }, 5)).some(e => e.detail?.account === "cia"));
  // expired: nothing happens, the request stays pending
  await u.add("cleo", await users.hashPassword("rätt häst batteri"), "admin", T3);
  await u.setConfirmedEmail("cleo", "cleo@gmail.com");
  assert.equal(await CA.requestClubAdmin(await me("cleo"), REQ, "sv", recorder, null, "Cleo"), "sent");
  const r3 = (await C.requests({ name: "cleo", status: "pending" }))[0];
  // (the club has an admin now: make the request old enough to be the operator's)
  const d = JSON.parse(readFileSync(clubFile(), "utf8"));
  d.requests.find((x: { id: string }) => x.id === r3.id).createdAt = new Date(Date.now() - 8 * 86400_000).toISOString();
  writeFileSync(clubFile(), JSON.stringify(d));
  assert.equal(await CA.sendVerification(r3.id, "kansli@tredjeif.se", "olof", recorder, null, async n => n), "ok");
  const token3 = mails.filter(m => m.kind === "verify").at(-1)!.token!;
  const d2 = JSON.parse(readFileSync(clubFile(), "utf8"));
  for (const v of d2.verifications) if (v.requestId === r3.id) v.expiresAt = new Date(Date.now() - 1000).toISOString();
  writeFileSync(clubFile(), JSON.stringify(d2));
  assert.equal(await CA.verificationInfo(token3), null);
  assert.deepEqual(await CA.confirmVerification(token3, "ip1", recorder), { ok: false });
  assert.equal((await C.request(r3.id))!.status, "pending");
  assert.deepEqual(await CA.confirmVerification("x".repeat(43), "ip1", recorder), { ok: false });
});

/* ---------- who may act ---------- */

test("authorization: a coach who isn't club admin, another club's admin, the team account and the operator are refused by every /klubb action", async () => {
  const C = CL.clubs();
  assert.equal(await C.isAdmin("first", "alva"), true);
  await bill("first", { premium: 2, premium_unlimited: 0 });
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL) => { calls.push(String(url)); return new Response("{}", { status: 500 }); }) as typeof fetch;
  // [action, does it name something of the first club (a team, a request, an admin)?]; the
  // others act on the caller's own club, which another club's admin has (hers, not this one)
  const attempts = (other: string): [() => Promise<unknown>, boolean][] => [
    [() => act.giveLicence(null, form({ team: F, tier: "premium" })), true],
    [() => act.removeLicence(null, form({ team: F })), true],
    [() => act.moveLicence(null, form({ team: F, to: A2 })), true],
    [() => act.decideClubRequest(null, form({ id: other, do: "approve" })), true],
    [() => act.removeClubAdmin(null, form({ name: "alva" })), true],
    [() => act.handOver(null, form({ to: "arne" })), true],
    [() => act.addAdmin(null, form({ name: "arne" })), true],
    [() => act.setQuantities(null, form({ premium: "5", unlimited: "0" })), false],
    [() => act.buyLicences(null, form({ premium: "1", unlimited: "0", pay: "card" })), false],
    [() => act.openPortal(), false],
  ];
  const T = (await import("../src/lib/i18n")).dictOf("sv");
  try {
    // a pending request in the first club, which nobody here may decide
    await u.add("ylva", await users.hashPassword("rätt häst batteri"), "admin", F);
    await u.setConfirmedEmail("ylva", "ylva@exempel.se");
    await CA.requestClubAdmin(await me("ylva"), REQ, "sv", recorder, null, "Ylva");
    const pending = (await C.requests({ name: "ylva", status: "pending" }))[0].id;
    const actors: [string, () => Promise<void>][] = [
      ["arne (coach, not club admin)", () => asCoach("arne")],
      ["bea (another club's admin)", () => asCoach("bea")],
      ["laget (the team account)", () => asCoach("laget")],
      ["olof (operator, coaches' cookie)", () => asCoach("olof")],
      ["olof (operator, platform cookie)", async () => { jar.clear(); jar.set(pf.PLATFORM_COOKIE, pf.makePlatformToken("olof", (await u.account("olof"))!.version)); }],
      ["nobody", async () => { jar.clear(); }],
    ];
    for (const [who, sign] of actors) {
      await sign();
      for (const [i, [a, named]] of attempts(pending).entries()) {
        if (who.startsWith("bea") && !named) continue;
        assert.deepEqual(await a(), { ok: false, msg: T.club.onlyAdmin }, `${who}: action ${i}`);
      }
    }
    // the club admin "bea" has a club, but not the first club: another club's team is not hers
    assert.equal(await C.isAdmin(CB, "bea"), true);
    // nothing happened: no licence, no Stripe call, the request still waits, alva still admin
    assert.equal((await C.licences("first")).length, 0);
    assert.deepEqual(calls, []);
    assert.equal((await C.request(pending))!.status, "pending");
    assert.equal(await C.isAdmin("first", "alva"), true);
    // the operator and a team account are never club admins, not even with a row
    assert.equal(await C.addAdmin("first", "olof", "test"), false);
    assert.equal(await C.addAdmin("first", "laget", "test"), false);
    assert.equal(await C.addAdmin("first", "bea", "test"), false); // not a coach of this club
    // and the right one may
    await asCoach("alva");
    assert.deepEqual(await act.giveLicence(null, form({ team: F, tier: "premium" })), { ok: true, msg: T.club.licenceGiven });
    assert.deepEqual(await act.giveLicence(null, form({ team: B, tier: "premium" })), { ok: false, msg: T.club.onlyAdmin }); // another club's team
    assert.equal((await C.licenceOf(B)), null);
  } finally { globalThis.fetch = real; }
});

test("the last club admin can be replaced but not removed", async () => {
  const C = CL.clubs();
  const T = (await import("../src/lib/i18n")).dictOf("sv");
  assert.deepEqual((await C.admins(CB)).map(a => a.name), ["bea"]);
  assert.equal(await C.removeAdmin(CB, "bea"), "last");
  await asCoach("bea");
  assert.deepEqual(await act.removeClubAdmin(null, form({ name: "bea" })), { ok: false, msg: T.club.lastAdmin });
  assert.equal(await C.replaceAdmin(CB, "bea", "alva", "test"), "not-allowed"); // not a coach of that club
  assert.match(await thrown(() => act.handOver(null, form({ to: "bo" }))), /;\/konton;/);
  assert.deepEqual((await C.admins(CB)).map(a => a.name), ["bo"]);
  assert.ok((await L.platformLog().query({ event: "club-admin-replaced" }, 5)).some(e => e.name === "bea" && e.detail?.to === "bo"));
  // two: one can go
  await C.addAdmin(CB, "bea", "bo");
  assert.equal(await C.removeAdmin(CB, "bea"), "ok");
  assert.equal(await C.removeAdmin(CB, "bo"), "last");
  // a club admin makes another coach of his club admin (told by mail); never one of another club
  await asCoach("bo");
  assert.deepEqual(await act.addAdmin(null, form({ name: "alva" })), { ok: false, msg: T.club.onlyAdmin });
  mails.length = 0;
  const bo = (await CA.clubAdminOf(await me("bo")))!;
  assert.equal(await CA.addClubAdmin(bo, "bea", recorder, null), true);
  assert.deepEqual(mails, [{ kind: "added", to: "bea@exempel.se" }]);
  assert.equal(await CA.addClubAdmin(bo, "bea", recorder, null), false); // already one
  assert.deepEqual((await C.admins(CB)).map(a => a.name), ["bo", "bea"]);
  assert.ok((await L.platformLog().query({ event: "club-admin-added" }, 5)).some(e => e.name === "bo" && e.detail?.account === "bea"));
  assert.equal(await C.removeAdmin(CB, "bea"), "ok");
});

/* ---------- licences ---------- */

test("licences: never more per tier than bought; move; another club's team never", async () => {
  const C = CL.clubs();
  // the first club: 2 Premium (one in use by the first team), no Obegränsad
  assert.equal(await C.assign("first", A2, "premium", "alva"), "ok");
  const T4 = (await u.createTeam({ name: "P16", clubId: "first" })).id;
  assert.equal(await C.assign("first", T4, "premium", "alva"), "full");
  assert.equal(await C.assign("first", T4, "premium_unlimited", "alva"), "full");
  assert.equal(await C.assign("first", B, "premium", "alva"), "not-in-club");
  // the same team again (or a tier change with room) is no second licence
  assert.equal(await C.assign("first", A2, "premium", "alva"), "ok");
  assert.equal((await C.licences("first")).length, 2);
  // move: to a team without one; never onto one that has one, never out of the club
  assert.equal(await C.move("first", A2, F, "alva"), "taken");
  assert.equal(await C.move("first", A2, B, "alva"), "not-in-club");
  assert.equal(await C.move("first", A2, T4, "alva"), "ok");
  assert.deepEqual((await C.licences("first")).map(l => l.team).sort(), [F, T4].sort());
  // Obegränsad bought: one of those
  await bill("first", { premium: 2, premium_unlimited: 1 });
  assert.equal(await C.assign("first", A2, "premium_unlimited", "alva"), "ok");
  assert.equal(await C.assign("first", T4, "premium_unlimited", "alva"), "full");
  // the club admin can't lower the number below what is in use (no call to Stripe)
  await asCoach("alva");
  const T = (await import("../src/lib/i18n")).dictOf("sv");
  assert.deepEqual(await act.setQuantities(null, form({ premium: "1", unlimited: "1" })), { ok: false, msg: T.club.qtyBelowUsed });
  assert.deepEqual(await act.setQuantities(null, form({ premium: "0", unlimited: "0" })), { ok: false, msg: T.club.qtyNone });
  assert.deepEqual(await act.setQuantities(null, form({ premium: "-1", unlimited: "0" })), { ok: false, msg: T.club.qtyInvalid });
  assert.deepEqual(await act.setQuantities(null, form({ premium: "201", unlimited: "0" })), { ok: false, msg: T.club.qtyInvalid });
  // Stripe lowering it elsewhere (the portal, the dashboard): the newest licences beyond it go
  const r = await bill("first", { premium: 1, premium_unlimited: 1 });
  assert.deepEqual(r, { applied: true, dropped: [T4] });
  assert.deepEqual((await C.licences("first")).map(l => [l.team, l.tier]).sort(), [[F, "premium"], [A2, "premium_unlimited"]].sort());
});

/* ---------- Premium and AI ---------- */

test("premium: a club licence gives its tier while the club's billing runs; the operator's gift wins; AI overage goes to the club's customer", async () => {
  // the first team has a gift (the first team's Fri premium): that wins over its licence
  const first = await A.teamPremium(F);
  assert.equal(first.status, "gift");
  assert.equal(first.source, undefined);
  // A2: Obegränsad through the club
  assert.deepEqual([(await A.teamPremium(A2)).source, await A.premiumTier(A2), await A.hasPremium(A2)], ["club", "premium_unlimited", true]);
  // a past_due club keeps it through the grace, then not
  await bill("first", { premium: 1, premium_unlimited: 1 }, "past_due");
  assert.equal(await A.hasPremium(A2), true);
  await bill("first", { premium: 1, premium_unlimited: 1 }, "basic");
  assert.equal(await A.hasPremium(A2), false);
  assert.equal((await A.teamPremium(A2)).source, undefined);
  await bill("first", { premium: 1, premium_unlimited: 1 });
  // pure rules
  const today = "2026-12-04";
  const own = A.premiumOf({ status: "trial", ends: "2026-12-20" }, today);
  const lic = { club: "c", tier: "premium_unlimited" as const, replaced: null, billing: { ...CL.emptyBilling("c"), status: "premium" } };
  // a paid club licence wins over the operator's trial (running or not); his gift still wins
  assert.deepEqual([A.withClub(own, lic, today).source, A.withClub(own, lic, today).tier], ["club", "premium_unlimited"]);
  assert.equal(A.withClub(A.premiumOf({ status: "trial", ends: "2026-12-01" }, today), lic, today).tier, "premium_unlimited");
  assert.equal(A.withClub(A.premiumOf({ status: "gift", ends: "2026-12-20" }, today), lic, today).source, undefined);
  assert.equal(A.withClub(A.premiumOf({ status: "gift", ends: null }, today), lic, today).source, undefined);
  // and with a club whose billing doesn't run, the trial stays
  assert.equal(A.withClub(own, { ...lic, billing: { ...lic.billing, status: "basic" } }, today).status, "trial");
  assert.equal(A.withClub(A.premiumOf({ status: "past_due", ends: "2026-12-01" }, today), lic, today).notice, null); // no notice for the club's payment
  assert.equal(A.clubRunning({ status: "cancelled", ends: "2026-12-03" }, today), false);
  assert.equal(A.clubRunning({ status: "gift", ends: null }, today), false); // never an operator status on a club

  // AI overage for a club-licensed Premium team: the club's customer
  const Bl = await import("../src/lib/billing");
  process.env.AI_QUOTA_INCLUDED = "0";
  const T5 = (await u.createTeam({ name: "F12", clubId: CB })).id;
  await bill(CB, { premium: 1, premium_unlimited: 0 });
  assert.equal(await CL.clubs().assign(CB, T5, "premium", "bo"), "ok");
  const sent: Record<string, string>[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    assert.equal(String(url), "https://api.stripe.com/v1/billing/meter_events");
    sent.push(Object.fromEntries(new URLSearchParams(String(init?.body))));
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const now = new Date("2026-12-04T12:00:00Z");
    assert.deepEqual(await Bl.reportAiUsage(T5, 1, now), { used: 1, included: 0, billed: 1 });
    assert.equal(sent[0]["payload[stripe_customer_id]"], "cus_" + CB);
    assert.equal(sent[0].identifier, `ai:${T5}:2026-12:p1`);
    // Obegränsad through the club: never billed
    assert.deepEqual(await Bl.reportAiUsage(A2, 1, now), { used: 1, included: null, billed: 0 });
    assert.equal(sent.length, 1);
  } finally { globalThis.fetch = real; delete process.env.AI_QUOTA_INCLUDED; }
});

/* ---------- Stripe ---------- */

type Call = { method: string; path: string; body: Record<string, string>; idem: string | null };
function stubStripe(answer: (c: Call) => Response | null) {
  const calls: Call[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const h = (init?.headers ?? {}) as Record<string, string>;
    const c = { method: init?.method ?? "GET", path: String(url).replace("https://api.stripe.com/v1/", ""), body: Object.fromEntries(new URLSearchParams(String(init?.body ?? ""))), idem: h["idempotency-key"] ?? null };
    calls.push(c);
    return answer(c) ?? new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}
const ok = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });

test("stripe: a takeover expires the team's checkouts and ends every live subscription with credit (also under a gift); if none can end, no licence; never while the club's subscription doesn't run", async () => {
  const C = CL.clubs();
  const T = (await import("../src/lib/i18n")).dictOf("sv");
  const T6 = (await u.createTeam({ name: "F10", clubId: CB })).id;
  const T7 = (await u.createTeam({ name: "F11", clubId: CB })).id;
  const T8 = (await u.createTeam({ name: "F9", clubId: CB })).id;
  const T9 = (await u.createTeam({ name: "F8", clubId: CB })).id;
  await bill(CB, { premium: 4, premium_unlimited: 0 });
  const own = (team: string, status: "premium" | "cancelled", sub: string) => P.plans().applyStripe(team, { plan: { status, ends: status === "cancelled" ? "2099-01-01" : null }, tier: "premium", customer: "cus_" + sub, subscription: sub, eventAt: 1, eventId: "evt_" + sub, reason: "test" });
  await own(T6, "premium", "sub_t6");
  await own(T7, "cancelled", "sub_t7");
  await own(T8, "premium", "sub_t8");
  await P.plans().set(T8, { status: "gift", ends: "2099-01-01" }, "olof", "test"); // a gift on top of a running subscription
  await own(T9, "premium", "sub_t9");
  // Stripe: each customer's live subscriptions (T6 also an old ended one), an open checkout on T6's
  const live: Record<string, { id: string; status: string }[]> = {
    cus_sub_t6: [{ id: "sub_t6", status: "active" }, { id: "sub_t6_old", status: "canceled" }, { id: "sub_t6_b", status: "past_due" }],
    cus_sub_t7: [{ id: "sub_t7", status: "active" }],
    cus_sub_t8: [{ id: "sub_t8", status: "active" }],
  };
  const s = stubStripe(c => {
    const m = /^subscriptions\?customer=([^&]+)/.exec(c.path);
    if (c.method === "GET" && m) return ok({ data: live[m[1]] ?? [] });
    if (c.method === "GET" && c.path.startsWith("checkout/sessions?customer=cus_sub_t6")) return ok({ data: [{ id: "cs_t6" }] });
    if (c.method === "GET" && c.path.startsWith("checkout/sessions?")) return ok({ data: [] });
    if (c.method === "POST" && c.path === "checkout/sessions/cs_t6/expire") return ok({ id: "cs_t6" });
    if (c.method === "DELETE" && /^subscriptions\/sub_t(6|6_b|8)\?/.test(c.path)) return ok({ status: "canceled" });
    return null; // sub_t7 can't be cancelled
  });
  try {
    await asCoach("bo");
    assert.deepEqual(await act.giveLicence(null, form({ team: T6, tier: "premium" })), { ok: true, msg: T.club.ownCancelled });
    assert.deepEqual(s.calls.map(c => `${c.method} ${c.path.replace(/\?.*/, "")}`), [
      "GET subscriptions", "GET checkout/sessions", "POST checkout/sessions/cs_t6/expire",
      "DELETE subscriptions/sub_t6", "DELETE subscriptions/sub_t6_b",
    ]);
    assert.ok(s.calls.filter(c => c.method === "DELETE").every(c => c.path.endsWith("?prorate=true&invoice_now=true")));
    // what /premium tells the team's coaches: the club pays, and their own subscriptions were replaced
    assert.deepEqual([(await C.licenceOf(T6))?.tier, (await C.licenceOf(T6))?.replaced], ["premium", "sub_t6,sub_t6_b"]);
    assert.equal((await A.teamPremium(T6)).source, "club");
    // a gift on top of a running subscription: that subscription ends too
    s.calls.length = 0;
    assert.deepEqual(await act.giveLicence(null, form({ team: T8, tier: "premium" })), { ok: true, msg: T.club.ownCancelled });
    assert.ok(s.calls.some(c => c.method === "DELETE" && c.path.startsWith("subscriptions/sub_t8?")));
    // Stripe refuses the only cancel: the licence is taken back
    assert.deepEqual(await act.giveLicence(null, form({ team: T7, tier: "premium" })), { ok: false, msg: T.club.ownCancelFailed });
    assert.equal(await C.licenceOf(T7), null);
    const log = await L.platformLog().query({ event: "club-licence" }, 10);
    assert.ok(log.some(e => e.name === "bo" && e.detail?.team === T6 && (e.detail?.ended as string[]).join() === "sub_t6,sub_t6_b"));
    // the club's subscription has ended: nothing is given or moved, and nothing of the team's own is touched
    await bill(CB, { premium: 4, premium_unlimited: 0 }, "basic");
    s.calls.length = 0;
    assert.deepEqual(await act.giveLicence(null, form({ team: T9, tier: "premium" })), { ok: false, msg: T.club.notRunning });
    assert.deepEqual(await act.moveLicence(null, form({ team: T6, to: T9 })), { ok: false, msg: T.club.notRunning });
    assert.deepEqual(s.calls, []);
    assert.equal(await C.licenceOf(T9), null);
    assert.equal(await C.assign(CB, T9, "premium", "bo"), "not-running"); // the store refuses it too
    assert.equal(await C.move(CB, T6, T9, "bo"), "not-running");
    await bill(CB, { premium: 4, premium_unlimited: 0 });
  } finally { s.restore(); }
});

test("stripe: changing the numbers is one prorated update of the club's subscription; buying by invoice or card", async () => {
  const T = (await import("../src/lib/i18n")).dictOf("sv");
  await bill(CB, { premium: 3, premium_unlimited: 0 }, "premium", "sub_cb");
  const s = stubStripe(c => {
    if (c.method === "GET" && c.path === "subscriptions/sub_cb") return ok({ id: "sub_cb", items: { data: [{ id: "si_p", price: { id: "price_p" }, quantity: 3 }, { id: "si_ai", price: { id: "price_ai" } }] } });
    if (c.method === "POST" && c.path === "subscriptions/sub_cb") return ok({ id: "sub_cb" });
    return null;
  });
  try {
    await asCoach("bo");
    assert.deepEqual(await act.setQuantities(null, form({ premium: "4", unlimited: "2" })), { ok: true, msg: T.club.qtySaved });
    const post = s.calls.find(c => c.method === "POST")!;
    assert.deepEqual(post.body, {
      proration_behavior: "create_prorations", "automatic_tax[enabled]": "true",
      "items[0][id]": "si_p", "items[0][quantity]": "4", "items[1][price]": "price_u", "items[1][quantity]": "2",
    });
    // the numbers come from Stripe's event, not from here
    assert.deepEqual((await CL.clubs().billing(CB))!.qty, { premium: 3, premium_unlimited: 0 });
  } finally { s.restore(); }

  // a club without a subscription buys: by invoice (send_invoice, 30 days, automatic tax, VAT id)
  const CD = await u.createClub("Fjärde BK");
  const T8 = (await u.createTeam({ name: "Fjärde", clubId: CD })).id;
  await u.add("dan", await users.hashPassword("rätt häst batteri"), "admin", T8);
  await CL.clubs().addAdmin(CD, "dan", "test");
  const s2 = stubStripe(c => {
    if (c.path === "customers") return ok({ id: "cus_cd" });
    if (c.path.startsWith("subscriptions?customer=")) return ok({ data: [] });
    if (c.path === "customers/cus_cd") return ok({ id: "cus_cd" });
    if (c.path.startsWith("customers/cus_cd/tax_ids?")) return ok({ data: [] });
    if (c.path === "customers/cus_cd/tax_ids") return ok({ id: "txi_1" });
    if (c.path === "subscriptions") return ok({ id: "sub_cd", status: "active" });
    if (c.path.startsWith("checkout/sessions?")) return ok({ data: [] });
    if (c.path === "checkout/sessions") return ok({ url: "https://checkout.stripe.com/c/club" });
    return null;
  });
  try {
    await asCoach("dan");
    const inv = { premium: "2", unlimited: "1", pay: "invoice", org: "Fjärde BK", email: "Faktura@FjardeBK.se", line1: "Isvägen 1", postal: "12345", city: "Surte", country: "SE" };
    assert.deepEqual(await act.buyLicences(null, form({ ...inv, line1: "" })), { ok: false, msg: T.club.invoiceMissing });
    assert.deepEqual(await act.buyLicences(null, form({ ...inv, vat: "123" })), { ok: false, msg: T.club.vatInvalid });
    // the first invoice is capped per tier until the club has paid once
    assert.deepEqual(await act.buyLicences(null, form({ ...inv, premium: String(CL.FIRST_INVOICE_CAP + 1) })), { ok: false, msg: T.club.invoiceCap(CL.FIRST_INVOICE_CAP) });
    assert.equal(s2.calls.length, 0);
    assert.deepEqual(await act.buyLicences(null, form({ ...inv, vat: "se 8024-0000 0001" })), { ok: true, msg: T.club.invoiceStarted("faktura@fjardebk.se") });
    const byPath = (p: string) => s2.calls.find(c => c.method === "POST" && c.path === p)!;
    assert.equal(byPath("customers").idem, `lovtac-club-customer-${CD}`);
    // one subscription per club and day, however many submit at once
    assert.equal(byPath("subscriptions").idem, `lovtac-club-sub-${CD}-${A.todayIn()}`);
    assert.equal(byPath("customers").body["metadata[club]"], CD);
    assert.deepEqual(byPath("customers/cus_cd/tax_ids").body, { type: "eu_vat", value: "SE802400000001" });
    assert.equal(byPath("customers/cus_cd").body["address[postal_code]"], "12345");
    assert.deepEqual(byPath("subscriptions").body, {
      customer: "cus_cd", collection_method: "send_invoice", days_until_due: "30", "automatic_tax[enabled]": "true", "metadata[club]": CD,
      "items[0][price]": "price_p", "items[0][quantity]": "2", "items[1][price]": "price_u", "items[1][quantity]": "1", "items[2][price]": "price_ai",
    });
    assert.equal((await CL.clubs().billing(CD))!.customer, "cus_cd"); // the customer is kept
    // by card: a Checkout Session for the club (metadata club, quantities, Stripe Tax)
    s2.calls.length = 0;
    const where = await thrown(() => act.buyLicences(null, form({ premium: "3", unlimited: "0", pay: "card" })));
    assert.match(decodeURIComponent(where), /checkout\.stripe\.com\/c\/club/);
    const cs = s2.calls.find(c => c.method === "POST" && c.path === "checkout/sessions")!;
    assert.equal(cs.body["metadata[club]"], CD);
    assert.equal(cs.body["subscription_data[metadata][club]"], CD);
    assert.equal(cs.body["line_items[0][quantity]"], "3");
    assert.equal(cs.body["automatic_tax[enabled]"], "true");
    assert.equal(cs.body["tax_id_collection[enabled]"], "true");
    assert.equal(cs.body.client_reference_id, undefined); // never read as a team
    // the unpaid invoice subscription: raising it is capped too, until an invoice is paid
    const ch = { customer: "cus_cd", subscription: "sub_cd", reason: "test" };
    await CL.clubs().applyStripe(CD, { ...ch, plan: { status: "premium", ends: null }, qty: { premium: 2, premium_unlimited: 1 }, collection: "invoice", eventAt: ++at, eventId: `evt_${at}` });
    const big = form({ premium: String(CL.FIRST_INVOICE_CAP + 5), unlimited: "1" });
    assert.deepEqual(await act.setQuantities(null, big), { ok: false, msg: T.club.invoiceCap(CL.FIRST_INVOICE_CAP) });
    await CL.clubs().applyStripe(CD, { ...ch, plan: null, qty: null, collection: null, paid: true, eventAt: ++at, eventId: `evt_${at}` });
    assert.deepEqual(await act.setQuantities(null, big), { ok: false, msg: T.club.failed }); // past the cap: on to Stripe (stubbed away)
    // a second purchase while the stored subscription runs is refused before Stripe
    assert.deepEqual(await act.buyLicences(null, form({ ...inv, vat: "" })), { ok: false, msg: T.club.hasSubscription });
  } finally { s2.restore(); }
});

/* ---------- the webhook ---------- */

const sign = (body: string, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${createHmac("sha256", SECRET).update(`${t}.${body}`).digest("hex")}`;
let n = 0;
const event = (type: string, object: Record<string, unknown>, created?: number) => {
  const k = ++n; // ids never repeat, whatever the time
  return { id: `evt_c${k}_${type.replace(/\W/g, "")}`, type, created: created ?? 2_000_000_000 + k, data: { object } };
};
async function post(e: unknown) {
  const body = JSON.stringify(e);
  const r = await hook.POST(new Request("http://localhost:3000/api/stripe/webhook", { method: "POST", headers: { "content-type": "application/json", "stripe-signature": sign(body) }, body }));
  return { status: r.status, json: await r.json() as Record<string, unknown> };
}
const items = (p: number, u2: number) => ({ data: [
  ...(p ? [{ id: "si_p", price: { id: "price_p" }, quantity: p }] : []),
  ...(u2 ? [{ id: "si_u", price: { id: "price_u" }, quantity: u2 }] : []),
  { id: "si_ai", price: { id: "price_ai" } },
] });

test("webhook: a club's checkout, quantities, order, once; lowered → the newest licences go; ended; a team's plan untouched", async () => {
  const C = CL.clubs();
  const CE = await u.createClub("Femte BK");
  const E1 = (await u.createTeam({ name: "E1", clubId: CE })).id;
  const E2 = (await u.createTeam({ name: "E2", clubId: CE })).id;
  const before = await P.plans().get(E1);
  // a completed Checkout carries no items: the webhook asks Stripe for the subscription
  let stripeUp = true;
  const s = stubStripe(c => c.method === "GET" && c.path === "subscriptions/sub_ce" && stripeUp
    ? ok({ id: "sub_ce", status: "active", collection_method: "charge_automatically", items: items(2, 0) }) : null);
  const t0 = 1_950_000_000;
  const done = event("checkout.session.completed", { mode: "subscription", payment_status: "paid", metadata: { club: CE }, customer: "cus_ce", subscription: "sub_ce" }, t0);
  try {
    // Stripe down: 500, the claim is given back, and Stripe's retry stores it
    stripeUp = false;
    assert.equal((await post(done)).status, 500);
    stripeUp = true;
    assert.deepEqual(await post(done), { status: 200, json: { ok: true } });
    assert.deepEqual(await post(done), { status: 200, json: { duplicate: true } });
  } finally { s.restore(); }
  let b = (await C.billing(CE))!;
  assert.deepEqual([b.status, b.customer, b.subscription, b.qty, b.collection, !!b.paidAt], ["premium", "cus_ce", "sub_ce", { premium: 2, premium_unlimited: 0 }, "card", true]);
  // the subscription's own created event, older than the Checkout, arriving late: the
  // licences are already there and stay (it changes nothing)
  await post(event("customer.subscription.created", { id: "sub_ce", customer: "cus_ce", status: "active", collection_method: "charge_automatically", items: items(7, 0) }, t0 - 1));
  b = (await C.billing(CE))!;
  assert.deepEqual([b.status, b.qty], ["premium", { premium: 2, premium_unlimited: 0 }]);
  // an invoice (no items) never blocks a later-arriving, older update that carries them
  await post(event("invoice.paid", { customer: "cus_ce", subscription: "sub_ce" }, t0 + 10));
  await post(event("customer.subscription.updated", { id: "sub_ce", customer: "cus_ce", status: "active", items: items(3, 0) }, t0 + 5));
  assert.equal((await C.billing(CE))!.qty.premium, 3);
  await post(event("customer.subscription.updated", { id: "sub_ce", customer: "cus_ce", status: "active", items: items(2, 0) }, t0 + 11));
  // later events find the club by its subscription (no metadata needed)
  b = (await C.billing(CE))!;
  assert.deepEqual([b.qty, b.collection], [{ premium: 2, premium_unlimited: 0 }, "card"]);
  assert.equal(await C.assign(CE, E1, "premium", "x"), "ok");
  await new Promise(r => setTimeout(r, 5)); // E2's is the newer
  assert.equal(await C.assign(CE, E2, "premium", "x"), "ok");
  assert.equal(await A.premiumTier(E2), "premium");
  // an older event that arrives late changes nothing
  await post(event("customer.subscription.updated", { id: "sub_ce", customer: "cus_ce", status: "active", items: items(5, 0) }, 1_000_000_000));
  assert.equal((await C.billing(CE))!.qty.premium, 2);
  // lowered to 1 in the portal: the newest licence (E2) goes, logged
  await post(event("customer.subscription.updated", { id: "sub_ce", customer: "cus_ce", status: "active", collection_method: "send_invoice", items: items(1, 0) }));
  assert.deepEqual((await C.licences(CE)).map(l => l.team), [E1]);
  assert.equal((await C.billing(CE))!.collection, "invoice");
  const log = await L.platformLog().query({ event: "stripe" }, 50);
  assert.ok(log.some(e => e.detail?.club === CE && Array.isArray(e.detail?.dropped) && (e.detail.dropped as string[]).includes(E2)));
  // a failed payment: the grace; paid: premium again
  await post(event("invoice.payment_failed", { customer: "cus_ce", parent: { subscription_details: { subscription: "sub_ce", metadata: { club: CE } } } }));
  assert.equal((await C.billing(CE))!.status, "past_due");
  assert.equal(await A.hasPremium(E1), true);
  await post(event("invoice.paid", { customer: "cus_ce", subscription: "sub_ce" }));
  assert.equal((await C.billing(CE))!.status, "premium");
  // a subscription that isn't ours (no club, none of our prices) changes nothing
  await post(event("customer.subscription.updated", { id: "sub_other", customer: "cus_ce", status: "canceled", items: { data: [{ price: { id: "price_x" }, quantity: 9 }] } }));
  assert.equal((await C.billing(CE))!.status, "premium");
  // ended: no Premium from the licence (kept, for a renewal)
  await post(event("customer.subscription.deleted", { id: "sub_ce", customer: "cus_ce", status: "canceled", items: items(1, 0) }));
  assert.equal((await C.billing(CE))!.status, "basic");
  assert.equal(await A.hasPremium(E1), false);
  assert.equal((await C.licences(CE)).length, 1);
  // none of it touched a team's own plan
  assert.deepEqual(await P.plans().get(E1), before);
  assert.equal(await P.plans().teamOfStripe({ customer: "cus_ce", subscription: "sub_ce" }), null);
  // metadata naming a club that doesn't exist: not a club's, and no team either
  assert.deepEqual((await post(event("checkout.session.completed", { mode: "subscription", payment_status: "paid", metadata: { club: "no-such-club" }, customer: "cus_zz", subscription: "sub_zz" }))).json, { ignored: "no team" });
  // the pure rules
  const S = await import("../src/lib/stripe");
  const prices = { premium: "price_p", unlimited: "price_u" };
  assert.deepEqual(S.quantitiesOf({ items: items(3, 2) }, prices), { premium: 3, premium_unlimited: 2 });
  assert.equal(S.clubChange(event("customer.subscription.updated", { id: "sub_x", status: "active", items: { data: [{ price: { id: "price_x" } }] } }), null, "2026-12-04", prices), null);
  assert.equal(S.clubChange(event("customer.subscription.updated", { id: "sub_x", status: "active", metadata: { club: CE }, items: items(1, 0) }), null, "2026-12-04", prices)?.plan?.status, "premium");
});
