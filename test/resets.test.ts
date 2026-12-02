import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { base32Encode, hotp, stepAt } from "../src/lib/totp";
import { sv } from "../src/lib/i18n/sv";

process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
let lib: typeof import("../src/lib/resets");
let users: typeof import("../src/lib/users");
let mfa: typeof import("../src/lib/mfa");
let mail: typeof import("../src/lib/mail");
// The file stores keep their data under process.cwd()/.data, so run in a scratch directory.
before(async () => {
  delete process.env.DATABASE_URL;
  delete process.env.APP_PASSWORD;
  delete process.env.SUPER_ADMIN;
  delete process.env.SUPER_ADMIN_TOTP;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-resets-")));
  lib = await import("../src/lib/resets");
  users = await import("../src/lib/users");
  mfa = await import("../src/lib/mfa");
  mail = await import("../src/lib/mail");
});

const FILE = () => join(process.cwd(), ".data", "password_resets.json");
let ipN = 0;
const ip = () => `ip${++ipN}`; // a fresh caller, so the per-IP limit stays out of the way
const form = (token: string, pass = "rinkside-42", code = "") => ({ token, pass, pass2: pass, code });

test("a token works once, only its hash is stored, and it expires", async () => {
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

test("a new token ends the older unused ones; forget() ends all", async () => {
  const r = lib.resets();
  const a = await r.create("bo"), b = await r.create("bo");
  const other = await r.create("cecilia");
  assert.equal(await r.valid(a), null);
  assert.equal(await r.valid(b), "bo");
  assert.equal(await r.valid(other), "cecilia"); // another account's link is untouched
  await r.forget("bo");
  assert.equal(await r.use(b), null);
});

test("e-mail addresses: normalised, validated, one account each, never the team account", async () => {
  const { normalEmail } = users;
  assert.equal(normalEmail("  Erik.Ek@Example.SE "), "erik.ek@example.se");
  for (const bad of ["", "erik", "erik@", "@x.se", "erik@x", "a b@x.se", "a@b@x.se", "<a@x.se>", "a@x.s", "a@.se", `${"a".repeat(250)}@x.se`]) {
    assert.equal(normalEmail(bad), null, bad);
  }
  const u = await users.usersReady();
  const v = (await u.add("erik", "h", "admin", "erik@example.se"))!;
  assert.equal(await u.email("erik"), "erik@example.se");
  assert.equal(await u.nameByEmail("erik@example.se"), "erik");
  // the same address can't be given to a second account, at invite or later
  assert.equal(await u.add("frida", "h", "admin", "erik@example.se"), null);
  assert.equal(await u.account("frida"), null);
  const fv = (await u.add("frida", "h", "admin"))!;
  assert.deepEqual(await u.setEmail("frida", "erik@example.se", { version: fv }), { ok: false, why: "taken" });
  // a stale view is refused; his own address again is fine; removing frees it
  assert.deepEqual(await u.setEmail("erik", "new@example.se", { version: v - 1 }), { ok: false, why: "changed" });
  assert.deepEqual(await u.setEmail("erik", "erik@example.se", { version: v }), { ok: true });
  assert.deepEqual(await u.setEmail("erik", null, { version: v }), { ok: true });
  assert.equal(await u.email("erik"), null);
  assert.deepEqual(await u.setEmail("frida", "erik@example.se", { version: fv }), { ok: true });
  assert.equal(await u.nameByEmail("erik@example.se"), "frida");
  assert.equal((await u.account("erik"))?.version, v); // setting an address ends no session
  const tv = (await u.add("laget", "h", "team"))!;
  assert.deepEqual(await u.setEmail("laget", "team@example.se", { version: tv }), { ok: false, why: "changed" });
  assert.deepEqual(await u.setEmail("nobody", "x@example.se", { version: 0 }), { ok: false, why: "missing" });
});

test("the request gives the same result whether or not the account or address exists", async () => {
  const u = await users.usersReady();
  await u.add("gustav", "h", "admin", "gustav@example.se");
  await u.add("hanna", "h", "admin"); // no address
  const sent: { name: string; email: string; token: string }[] = [];
  const deliver = async (to: { name: string; email: string }, token: string) => { sent.push({ ...to, token }); };
  for (const who of ["nobody", "nobody@example.se", "hanna", "laget", "Ö!", "", "gustav@example.com"]) {
    assert.equal(await lib.requestReset(who, ip(), deliver), "sent", who);
  }
  assert.equal(sent.length, 0);
  assert.equal(await lib.requestReset(" GUSTAV ", ip(), deliver), "sent");
  assert.equal(await lib.requestReset("Gustav@Example.se", ip(), deliver), "sent");
  assert.deepEqual(sent.map(s => [s.name, s.email]), [["gustav", "gustav@example.se"], ["gustav", "gustav@example.se"]]);
  assert.equal(await lib.resets().valid(sent[0].token), null); // the second link replaced the first
  assert.equal(await lib.resets().valid(sent[1].token), "gustav");
  // a third mail, then the per-account cap: still the same answer, but no more mail
  assert.equal(await lib.requestReset("gustav", ip(), deliver), "sent");
  assert.equal(await lib.requestReset("gustav", ip(), deliver), "sent");
  assert.equal(sent.length, 3);
  // the visible limit is per typed text and per IP, the same for unknown names
  const me = ip();
  for (let i = 0; i < lib.RESET_MAILS; i++) assert.equal(await lib.requestReset("ingen", me, deliver), "sent");
  assert.equal(await lib.requestReset("ingen", me, deliver), "limited");
});

test("completing: new password, every session ended, token used up", async () => {
  const u = await users.usersReady();
  const v = (await u.add("ida", await users.hashPassword("old-password-1"), "admin", "ida@example.se"))!;
  const token = await lib.resets().create("ida");
  assert.deepEqual(await lib.completeReset(form(token, "short"), ip(), sv), { ok: false, msg: sv.errors.passwordShort(8) });
  assert.deepEqual(await lib.completeReset({ ...form(token), pass2: "other-pass-9" }, ip(), sv), { ok: false, msg: sv.errors.passwordsDiffer });
  assert.equal(await lib.resets().valid(token), "ida"); // a wrong form doesn't use the link
  const r = await lib.completeReset(form(token), ip(), sv);
  assert.deepEqual(r, { ok: true, name: "ida", version: v + 1, codeStep: false });
  assert.equal((await u.account("ida"))?.version, v + 1);
  const cred = (await u.credentials("ida"))!;
  assert.ok(await users.checkPassword("rinkside-42", cred.hash));
  assert.ok(!(await users.checkPassword("old-password-1", cred.hash)));
  const again = await lib.completeReset(form(token, "another-pass-7"), ip(), sv);
  assert.equal(again.ok, false);
  assert.ok(!again.ok && again.invalid);
  assert.equal((await lib.completeReset(form("bad"), ip(), sv)).ok, false);
});

test("with his own two-factor on, a code is required", async () => {
  const u = await users.usersReady();
  const v = (await u.add("jonas", "h", "admin", "jonas@example.se"))!;
  const key = mfa.newTotpSecret(), sealed = mfa.sealSecret(key, "jonas");
  await u.setupTwoFactor("jonas", sealed);
  const codes = mfa.newBackupCodes();
  const on = await u.enableTwoFactor("jonas", sealed, stepAt(Date.now()) - 5, codes.map(c => mfa.backupHash("jonas", c)!), { version: v });
  assert.ok(on.ok);
  const token = await lib.resets().create("jonas");
  assert.deepEqual(await lib.completeReset(form(token), ip(), sv), { ok: false, msg: sv.errors.wrongCode });
  assert.deepEqual(await lib.completeReset(form(token, "rinkside-42", "000000"), ip(), sv), { ok: false, msg: sv.errors.wrongCode });
  assert.equal(await lib.resets().valid(token), "jonas"); // still unused
  const r = await lib.completeReset(form(token, "rinkside-42", hotp(key, stepAt(Date.now()))), ip(), sv);
  assert.ok(r.ok);
  assert.equal((await u.account("jonas"))?.version, on.version + 1);
  // a backup code works too
  const t2 = await lib.resets().create("jonas");
  assert.ok((await lib.completeReset(form(t2, "rinkside-43", codes[0]), ip(), sv)).ok);
});

test("the super-admin still gives the env code after a reset", async () => {
  const u = await users.usersReady();
  await u.add("sigge", "h", "admin", "sigge@example.se");
  process.env.SUPER_ADMIN = "sigge";
  process.env.SUPER_ADMIN_TOTP = base32Encode(mfa.newTotpSecret());
  try {
    const r = await lib.completeReset(form(await lib.resets().create("sigge")), ip(), sv);
    assert.ok(r.ok && r.codeStep);
  } finally {
    delete process.env.SUPER_ADMIN;
    delete process.env.SUPER_ADMIN_TOTP;
  }
});

test("the team account can't be reset", async () => {
  const u = await users.usersReady();
  if (!(await u.account("laget"))) await u.add("laget", "h", "team");
  assert.equal(await lib.resetTarget("laget"), null);
  const before = (await u.account("laget"))!.version;
  const r = await lib.completeReset(form(await lib.resets().create("laget")), ip(), sv);
  assert.ok(!r.ok && r.invalid);
  assert.equal((await u.account("laget"))!.version, before);
});

test("the mail: escaped HTML, the link in both parts; without a key nothing is sent and production never logs the link", async () => {
  const link = "https://lovtac.se/login/aterstall/abc<def";
  const m = mail.resetMail(sv, "a@example.se", "erik", link);
  assert.equal(m.subject, sv.mail.resetSubject);
  assert.ok(m.text.includes(link) && m.text.includes("ERIK") && m.text.includes("30"));
  assert.ok(m.html.includes("abc&lt;def") && !m.html.includes("abc<def"));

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
