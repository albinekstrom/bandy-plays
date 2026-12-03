import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { base32Encode, hotp, stepAt } from "../src/lib/totp";
import { sv } from "../src/lib/i18n/sv";

process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
let lib: typeof import("../src/lib/resets");
let emails: typeof import("../src/lib/emails");
let users: typeof import("../src/lib/users");
let mfa: typeof import("../src/lib/mfa");
let mail: typeof import("../src/lib/mail");
let rl: typeof import("../src/lib/ratelimit");
let site: typeof import("../src/lib/siteUrl");
// The file stores keep their data under process.cwd()/.data, so run in a scratch directory.
before(async () => {
  delete process.env.DATABASE_URL;
  delete process.env.APP_PASSWORD;
  delete process.env.SUPER_ADMIN;
  delete process.env.SUPER_ADMIN_TOTP;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-resets-")));
  lib = await import("../src/lib/resets");
  emails = await import("../src/lib/emails");
  users = await import("../src/lib/users");
  mfa = await import("../src/lib/mfa");
  mail = await import("../src/lib/mail");
  rl = await import("../src/lib/ratelimit");
  site = await import("../src/lib/siteUrl");
});

const FILE = () => join(process.cwd(), ".data", "password_resets.json");
const USERS = () => join(process.cwd(), ".data", "users.json");
let ipN = 0;
const ip = () => `ip${++ipN}`; // a fresh caller, so the per-IP limits stay out of the way
const form = (token: string, pass = "rinkside-42", code = "") => ({ token, pass, pass2: pass, code });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** A trainer whose address is confirmed. */
async function trainer(name: string, role: "admin" | "team" = "admin") {
  const u = await users.usersReady();
  const v = (await u.add(name, await users.hashPassword("old-password-1"), role))!;
  if (role !== "team") assert.equal(await u.setConfirmedEmail(name, `${name}@example.se`), "ok");
  return { u, v };
}
/** Collects what an address change would mail. */
function mailbox() {
  const confirms: { to: string; name: string; token: string }[] = [], notices: { to: string; name: string }[] = [];
  return {
    confirms, notices,
    mails: {
      async confirm(to: string, name: string, token: string) { confirms.push({ to, name, token }); },
      async notice(to: string, name: string) { notices.push({ to, name }); },
    },
  };
}

test("mailed links use a fixed origin, never the request's host", () => {
  assert.equal(site.fixedOrigin({ NODE_ENV: "production" }), "https://lovtac.se");
  assert.equal(site.fixedOrigin({ NODE_ENV: "production", SITE_URL: "https://preview.example.app/x?y" }), "https://preview.example.app");
  assert.equal(site.fixedOrigin({ NODE_ENV: "production", SITE_URL: "javascript:alert(1)" }), null);
  assert.equal(site.fixedOrigin({ NODE_ENV: "production", SITE_URL: "not a url" }), null);
  assert.equal(site.fixedOrigin({ NODE_ENV: "test" }), "https://lovtac.se"); // only next dev uses the request
  assert.equal(site.fixedOrigin({ NODE_ENV: "development" }), "");
});

test("a reset token works once, only its hash is stored, and it expires", async () => {
  const r = lib.resets();
  const token = await r.create("anna");
  assert.match(token, lib.RESET_TOKEN_RE);
  assert.ok(!readFileSync(FILE(), "utf8").includes(token));
  assert.equal(await r.valid(token), "anna");
  assert.equal(await r.use(token), "anna");
  assert.equal(await r.use(token), null);
  assert.equal(await r.valid(token), null);

  const late = await r.create("anna");
  const all = JSON.parse(readFileSync(FILE(), "utf8")) as { name: string; usedAt?: string; expiresAt: string }[];
  for (const x of all) if (x.name === "anna" && !x.usedAt) x.expiresAt = new Date(Date.now() - 1000).toISOString();
  writeFileSync(FILE(), JSON.stringify(all));
  assert.equal(await r.valid(late), null);
  assert.equal(await r.use(late), null);
  assert.equal(await r.use("x".repeat(43)), null);
});

test("a new token ends the older ones; made at once, only one stays live", async () => {
  const r = lib.resets();
  const a = await r.create("bo"), b = await r.create("bo");
  const other = await r.create("cecilia");
  assert.equal(await r.valid(a), null);
  assert.equal(await r.valid(b), "bo");
  assert.equal(await r.valid(other), "cecilia"); // another account's link is untouched
  const many = await Promise.all([1, 2, 3, 4, 5].map(() => r.create("bo")));
  assert.equal((await Promise.all(many.map(x => r.valid(x)))).filter(Boolean).length, 1);
  await r.forget("bo");
  assert.equal((await Promise.all(many.map(x => r.valid(x)))).filter(Boolean).length, 0);
});

test("a claimed token can be given back, but not once a newer one exists", async () => {
  const r = lib.resets();
  const a = await r.create("dag");
  assert.equal(await r.use(a), "dag");
  await r.release(a);
  assert.equal(await r.valid(a), "dag");
  assert.equal(await r.use(a), "dag");
  const b = await r.create("dag");
  await r.release(a);
  assert.equal(await r.valid(a), null);
  assert.equal(await r.valid(b), "dag");
});

test("quota: a fixed window, not a backoff; refused tries don't stretch it", async () => {
  assert.ok(await rl.quota("q:test", 2, 1));
  assert.ok(await rl.quota("q:test", 2, 1));
  assert.ok(!(await rl.quota("q:test", 2, 1)));
  await sleep(500);
  assert.ok(!(await rl.quota("q:test", 2, 1)));
  await sleep(600); // 1.1 s after the window's first use
  assert.ok(await rl.quota("q:test", 2, 1));
});

test("addresses: normalised and validated; only a confirmed one counts", async () => {
  const { normalEmail } = users;
  assert.equal(normalEmail("  Erik.Ek@Example.SE "), "erik.ek@example.se");
  for (const bad of ["", "erik", "erik@", "@x.se", "erik@x", "a b@x.se", "a@b@x.se", "<a@x.se>", "a@x.s", "a@.se", `${"a".repeat(250)}@x.se`]) {
    assert.equal(normalEmail(bad), null, bad);
  }
  const u = await users.usersReady();
  const v = (await u.add("erik", "h", "admin"))!;
  const box = mailbox();
  assert.equal(await emails.changeEmail("erik", " Erik@Example.SE ", { version: v }, box.mails), "sent");
  // pending only: nothing on the account yet, no reset target
  assert.equal(await u.email("erik"), null);
  assert.equal(await emails.confirmations().pending("erik"), "erik@example.se");
  assert.equal(await lib.resetTarget("erik"), null);
  assert.deepEqual(box.confirms.map(c => [c.to, c.name]), [["erik@example.se", "erik"]]);
  assert.equal(box.notices.length, 0);
  // the link confirms it, once
  const ok = await emails.confirmEmail(box.confirms[0].token, ip());
  assert.deepEqual(ok, { ok: true, name: "erik", email: "erik@example.se" });
  assert.deepEqual(await emails.confirmEmail(box.confirms[0].token, ip()), { ok: false });
  assert.deepEqual(await u.email("erik"), { email: "erik@example.se", confirmed: true });
  assert.deepEqual(await lib.resetTarget("erik"), { name: "erik", email: "erik@example.se" });
  assert.equal(await emails.confirmations().pending("erik"), null);
  assert.equal((await u.account("erik"))?.version, v); // no session ends
  // the same address again: nothing to do; a stale view is refused
  assert.equal(await emails.changeEmail("erik", "erik@example.se", { version: v }, box.mails), "unchanged");
  assert.equal(await emails.changeEmail("erik", "x@example.se", { version: v - 1 }, box.mails), "changed");
  assert.equal(await emails.changeEmail("erik", "nope", { version: v }, box.mails), "invalid");
});

test("a new address: the old one is told and stays until the new one is confirmed", async () => {
  const { u, v } = await trainer("fanny");
  const box = mailbox();
  const reset = await lib.resets().create("fanny");
  assert.equal(await emails.changeEmail("fanny", "fanny.new@example.se", { version: v }, box.mails), "sent");
  assert.deepEqual(box.notices, [{ to: "fanny@example.se", name: "fanny" }]);
  assert.deepEqual(await lib.resetTarget("fanny"), { name: "fanny", email: "fanny@example.se" });
  assert.ok((await emails.confirmEmail(box.confirms[0].token, ip())).ok);
  assert.deepEqual(await lib.resetTarget("fanny"), { name: "fanny", email: "fanny.new@example.se" });
  assert.equal(await lib.resetTarget("fanny@example.se"), null);
  assert.equal(await lib.resets().valid(reset), null); // a link sent to the old address ends
  // removing: at once, and the address is told
  assert.equal(await emails.changeEmail("fanny", "", { version: v }, box.mails), "removed");
  assert.deepEqual(box.notices.at(-1), { to: "fanny.new@example.se", name: "fanny" });
  assert.equal(await u.email("fanny"), null);
});

test("a taken address: the same answer, but no link; an unconfirmed old copy gives way", async () => {
  const { u } = await trainer("gerd");
  const hv = (await u.add("hugo", "h", "admin"))!;
  const box = mailbox();
  assert.equal(await emails.changeEmail("hugo", "gerd@example.se", { version: hv }, box.mails), "sent");
  assert.equal(box.confirms.length, 0);
  assert.equal(await emails.confirmations().pending("hugo"), "gerd@example.se"); // looks the same on his page
  assert.equal(await u.setConfirmedEmail("hugo", "gerd@example.se"), "taken");
  assert.equal(await lib.resetTarget("gerd@example.se").then(x => x?.name), "gerd");
  // an address stored before confirmation existed: kept and readable, never mailed
  const all = JSON.parse(readFileSync(USERS(), "utf8")) as { name: string; email?: string }[];
  all.find(x => x.name === "hugo")!.email = "old@example.se";
  writeFileSync(USERS(), JSON.stringify(all));
  assert.deepEqual(await u.email("hugo"), { email: "old@example.se", confirmed: false });
  assert.equal(await lib.resetTarget("hugo"), null);
  assert.equal(await lib.resetTarget("old@example.se"), null);
  // whoever confirms it gets it; the unconfirmed copy is cleared
  await u.add("ines", "h", "admin");
  assert.equal(await u.setConfirmedEmail("ines", "old@example.se"), "ok");
  assert.equal(await u.email("hugo"), null);
});

test("the team account has no address and can't be reset", async () => {
  const { u, v } = await trainer("laget", "team");
  const box = mailbox();
  assert.equal(await emails.changeEmail("laget", "team@example.se", { version: v }, box.mails), "missing");
  assert.equal(await u.setConfirmedEmail("laget", "team@example.se"), "missing");
  assert.equal(await lib.resetTarget("laget"), null);
  const r = await lib.completeReset(form(await lib.resets().create("laget")), ip(), sv);
  assert.ok(!r.ok && r.invalid);
  assert.equal((await u.account("laget"))!.version, v);
});

test("asking for a link: the same answer whatever is typed; mails capped per account in a fixed window", async () => {
  const { u } = await trainer("jakob");
  const kv = (await u.add("kalle", "h", "admin"))!;
  await emails.changeEmail("kalle", "kalle@example.se", { version: kv }, mailbox().mails); // never confirmed
  const sent: { name: string; email: string; token: string }[] = [];
  const deliver = async (to: { name: string; email: string }, token: string) => { sent.push({ ...to, token }); };
  for (const who of ["nobody", "nobody@example.se", "kalle", "kalle@example.se", "laget", "Ö!", "", "jakob@example.com"]) {
    assert.equal(await lib.resetAllowed(who, ip()), true, who);
    assert.equal(await lib.sendReset(who, deliver), false, who);
  }
  assert.equal(sent.length, 0);
  assert.ok(await lib.sendReset(" JAKOB ", deliver));
  assert.ok(await lib.sendReset("Jakob@Example.se", deliver));
  assert.deepEqual(sent.map(s => [s.name, s.email]), [["jakob", "jakob@example.se"], ["jakob", "jakob@example.se"]]);
  assert.equal(await lib.resets().valid(sent[0].token), null); // the second link replaced the first
  assert.equal(await lib.resets().valid(sent[1].token), "jakob");
  assert.ok(await lib.sendReset("jakob", deliver));
  assert.equal(await lib.sendReset("jakob", deliver), false); // the 4th in 15 minutes: no mail
  assert.equal(sent.length, 3);
  await rl.forgetName("jakob"); // a removed account's caps go with it
  assert.ok(await lib.sendReset("jakob", deliver));
  // the visible limit is per typed text and per IP, the same for unknown names
  const me = ip();
  for (let i = 0; i < lib.RESET_LIMITS.typed; i++) assert.equal(await lib.resetAllowed("ingen", me), true);
  assert.equal(await lib.resetAllowed("ingen", me), false);
  assert.equal(await lib.resetAllowed("ingen", ip()), false); // the typed text, from anywhere
});

test("completing: new password, every session ended, token used up", async () => {
  const { u, v } = await trainer("lisa");
  const token = await lib.resets().create("lisa");
  assert.deepEqual(await lib.completeReset(form(token, "short"), ip(), sv), { ok: false, msg: sv.errors.passwordShort(8) });
  assert.deepEqual(await lib.completeReset({ ...form(token), pass2: "other-pass-9" }, ip(), sv), { ok: false, msg: sv.errors.passwordsDiffer });
  assert.equal(await lib.resets().valid(token), "lisa"); // a wrong form doesn't use the link
  const r = await lib.completeReset(form(token), ip(), sv);
  assert.deepEqual(r, { ok: true, name: "lisa", version: v + 1, codeChecked: false });
  // then signed in as /login would: a session at the new version, no code step
  assert.deepEqual(await lib.signInAfterReset("lisa", "rinkside-42", false), { version: v + 1, codeStep: false });
  assert.equal(await lib.signInAfterReset("lisa", "old-password-1", false), null);
  assert.equal((await u.account("lisa"))?.version, v + 1);
  const cred = (await u.credentials("lisa"))!;
  assert.ok(await users.checkPassword("rinkside-42", cred.hash));
  assert.ok(!(await users.checkPassword("old-password-1", cred.hash)));
  const again = await lib.completeReset(form(token, "another-pass-7"), ip(), sv);
  assert.ok(!again.ok && again.invalid);
  assert.equal((await lib.completeReset(form("bad"), ip(), sv)).ok, false);
});

test("with his own two-factor on, a code is required; the link is claimed before a code is used", async () => {
  const { u, v } = await trainer("måns");
  const key = mfa.newTotpSecret(), sealed = mfa.sealSecret(key, "måns");
  await u.setupTwoFactor("måns", sealed);
  const codes = mfa.newBackupCodes();
  const on = await u.enableTwoFactor("måns", sealed, stepAt(Date.now()) - 5, codes.map(c => mfa.backupHash("måns", c)!), { version: v });
  assert.ok(on.ok);
  const token = await lib.resets().create("måns");
  assert.deepEqual(await lib.completeReset(form(token), ip(), sv), { ok: false, msg: sv.errors.wrongCode });
  assert.deepEqual(await lib.completeReset(form(token, "rinkside-42", "000000"), ip(), sv), { ok: false, msg: sv.errors.wrongCode });
  assert.equal(await lib.resets().valid(token), "måns"); // a wrong code gives the link back
  // another tab used the link first: this one stops before the backup code is spent
  assert.equal(await lib.resets().use(token), "måns");
  const lost = await lib.completeReset(form(token, "rinkside-42", codes[0]), ip(), sv);
  assert.ok(!lost.ok && lost.invalid);
  assert.equal((await u.twoFactor("måns"))?.backups, 8);
  // a code from the app works
  const t1 = await lib.resets().create("måns");
  const r = await lib.completeReset(form(t1, "rinkside-42", hotp(key, stepAt(Date.now()))), ip(), sv);
  assert.ok(r.ok && r.codeChecked);
  assert.equal((await u.account("måns"))?.version, on.version + 1);
  // the code given on the form is the code step; without it /login/kod would ask for one
  assert.deepEqual(await lib.signInAfterReset("måns", "rinkside-42", true), { version: on.version + 1, codeStep: false });
  assert.equal((await lib.signInAfterReset("måns", "rinkside-42", false))?.codeStep, true);
  // and a backup code, used up by it
  const t2 = await lib.resets().create("måns");
  assert.ok((await lib.completeReset(form(t2, "rinkside-43", codes[0]), ip(), sv)).ok);
  assert.equal((await u.twoFactor("måns"))?.backups, 7);
});

test("a coach SUPER_ADMIN names still gives the env code after a reset", async () => {
  await trainer("sigge");
  process.env.SUPER_ADMIN = "sigge";
  process.env.SUPER_ADMIN_TOTP = base32Encode(mfa.newTotpSecret());
  try {
    const r = await lib.completeReset(form(await lib.resets().create("sigge")), ip(), sv);
    assert.ok(r.ok && !r.codeChecked);
    assert.equal((await lib.signInAfterReset("sigge", "rinkside-42", false))?.codeStep, true);
  } finally {
    delete process.env.SUPER_ADMIN;
    delete process.env.SUPER_ADMIN_TOTP;
  }
});

test("the operator (/platform) never gets an address, a link or a coaches' session", async () => {
  const u = await users.usersReady();
  const v = (await u.add("olof", await users.hashPassword("old-password-1"), users.OPERATOR))!;
  const box = mailbox();
  assert.equal(await emails.changeEmail("olof", "olof@example.se", { version: v }, box.mails), "missing");
  assert.equal(box.confirms.length + box.notices.length, 0);
  assert.equal(await u.setConfirmedEmail("olof", "olof@example.se"), "missing");
  // a confirmation token made for him anyway confirms nothing
  const ct = await emails.confirmations().create("olof", "olof@example.se");
  assert.equal((await emails.confirmEmail(ct, ip())).ok, false);
  assert.equal(await u.email("olof"), null);
  // even with a confirmed address on his row (written by hand): no link, by name or by address
  const all = JSON.parse(readFileSync(USERS(), "utf8")) as { name: string; email?: string; emailOk?: string }[];
  Object.assign(all.find(x => x.name === "olof")!, { email: "olof@example.se", emailOk: new Date().toISOString() });
  writeFileSync(USERS(), JSON.stringify(all));
  assert.equal(await u.nameByEmail("olof@example.se"), null);
  const sent: string[] = [];
  for (const who of ["olof", "olof@example.se"]) {
    assert.equal(await lib.resetTarget(who), null, who);
    assert.equal(await lib.sendReset(who, async (_to, token) => { sent.push(token); }), false, who);
  }
  assert.equal(sent.length, 0);
  // a token for him (never made by the app) completes nothing: password and sessions untouched
  const before = (await u.credentials("olof"))!;
  const r = await lib.completeReset(form(await lib.resets().create("olof")), ip(), sv);
  assert.ok(!r.ok && r.invalid);
  assert.deepEqual(await u.credentials("olof"), before);
  // and the sign-in step after a reset refuses him like /login does
  assert.equal(await lib.signInAfterReset("olof", "old-password-1", false), null);
});

test("the mails: escaped HTML, the link in both parts; without a key nothing is sent and production never logs the text", async () => {
  const link = "https://lovtac.se/login/aterstall/abc<def";
  const m = mail.resetMail(sv, "a@example.se", "Erik Berg", link);
  assert.equal(m.subject, sv.mail.resetSubject);
  assert.ok(m.text.includes(link) && m.text.includes("Erik Berg") && m.text.includes("30"));
  assert.ok(m.html.includes("abc&lt;def") && !m.html.includes("abc<def"));
  const c = mail.confirmMail(sv, "a@example.se", "Erik Berg", "https://lovtac.se/login/bekrafta/x");
  assert.ok(c.text.includes("/login/bekrafta/x") && c.text.includes("24") && c.subject === sv.mail.confirmSubject);
  const n = mail.noticeMail(sv, "a@example.se", "Erik Berg");
  assert.ok(n.text.includes("Erik Berg") && !n.text.includes("http"));

  const logged: string[] = [];
  const err = console.error, info = console.info;
  console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
  console.info = (...a: unknown[]) => { logged.push(a.join(" ")); };
  try {
    assert.equal(await mail.sendMail(m, { NODE_ENV: "production" }), false);
    assert.ok(logged.length === 1 && !logged[0].includes("aterstall"));
    assert.equal(await mail.sendMail(m, { NODE_ENV: "development" }), false);
    assert.ok(logged[1].includes(link)); // dev: the link in the console
  } finally { console.error = err; console.info = info; }

  const real = globalThis.fetch;
  let req: { url: string; init: RequestInit } | null = null;
  globalThis.fetch = (async (url: string, init: RequestInit) => { req = { url, init }; return new Response("{}", { status: 200 }); }) as typeof fetch;
  try {
    assert.equal(await mail.sendMail(m, { RESEND_API_KEY: "re_test" }), true);
  } finally { globalThis.fetch = real; }
  const sentReq = req as { url: string; init: RequestInit } | null;
  assert.equal(sentReq?.url, "https://api.resend.com/emails");
  assert.equal((sentReq?.init.headers as Record<string, string>).Authorization, "Bearer re_test");
  const body = JSON.parse(String(sentReq?.init.body));
  assert.deepEqual([body.from, body.to, body.reply_to], ["Lovtac <no-reply@lovtac.se>", ["a@example.se"], "info@lovtac.se"]);
});
