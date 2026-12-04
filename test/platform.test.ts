import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { base32Encode, hotp, stepAt } from "../src/lib/totp";

const SECRET = "test-secret-test-secret-test-secret-123";
process.env.AUTH_SECRET = SECRET;
const REPO = process.cwd();
const KEY = Buffer.from("12345678901234567890");
const CFG = { name: "olof", key: KEY };
const NOW = 1_700_000_000_000;

let pf: typeof import("../src/lib/platform");
let session: typeof import("../src/lib/session");
let auth: typeof import("../src/lib/auth");
let users: typeof import("../src/lib/users");
let accounts: typeof import("../src/lib/accounts");
let proxy: typeof import("../src/proxy").proxy;
let NextRequest: typeof import("next/server").NextRequest;
let OP_PASS_HASH: string;
before(async () => {
  delete process.env.DATABASE_URL;
  delete process.env.APP_PASSWORD;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-platform-")));
  pf = await import("../src/lib/platform");
  session = await import("../src/lib/session");
  auth = await import("../src/lib/auth");
  users = await import("../src/lib/users");
  accounts = await import("../src/lib/accounts");
  ({ proxy } = await import("../src/proxy"));
  ({ NextRequest } = await import("next/server"));
  OP_PASS_HASH = await users.hashPassword("rätt häst batteri");
  const u = await users.usersReady();
  await u.add("olof", OP_PASS_HASH, users.OPERATOR);
  await u.add("anna", OP_PASS_HASH, "admin", "first");
});

/* ---------- the cookie ---------- */

test("a platform token can't be made from a coaches' token, nor the other way round", async () => {
  const p = pf.makePlatformToken("olof", 3);
  assert.deepEqual(pf.checkPlatformToken(p), { name: "olof", version: 3 });
  const c = await session.makeToken("olof", 3);
  assert.deepEqual(await session.checkToken(c), { name: "olof", version: 3 });
  // each refuses the other's token as it is
  assert.equal(pf.checkPlatformToken(c), null);
  assert.equal(await session.checkToken(p), null);
  // the same body under the other key: the platform signature doesn't verify as a session ...
  const [, name, exp, ver, sig] = p.split(".");
  assert.equal(await session.checkToken(`${name}.${Math.min(Number(exp), Number(c.split(".")[1]))}.${ver}.${sig}`), null);
  assert.equal(await session.checkToken(`${name}.${exp}.${ver}.${sig}`), null);
  // ... and a body signed with AUTH_SECRET itself (the coaches' key) doesn't verify as a platform token
  const body = `p1.${name}.${exp}.${ver}`;
  for (const msg of [body, "platform-session:" + body]) {
    assert.equal(pf.checkPlatformToken(`${body}.${createHmac("sha256", SECRET).update(msg).digest("hex")}`), null, msg);
  }
  assert.equal(pf.checkPlatformToken(`p1.${c}`), null);
  // tampered fields
  const flip = (x: string) => x.replace(/.$/, ch => (ch === "0" ? "1" : "0"));
  for (const bad of [`p1.anna.${exp}.${ver}.${sig}`, `p1.${name}.${Number(exp) + 60}.${ver}.${sig}`, `p1.${name}.${exp}.4.${sig}`,
    `p1.${name}.${exp}.${ver}.${flip(sig)}`, `p2.${name}.${exp}.${ver}.${sig}`, "", undefined, "a.b.c.d.e"]) {
    assert.equal(pf.checkPlatformToken(bad), null, String(bad));
  }
});

test("the platform token lasts 8 hours, absolute", () => {
  const p = pf.makePlatformToken("olof", 1, NOW);
  assert.ok(pf.checkPlatformToken(p, NOW + (8 * 3600 - 1) * 1000));
  assert.equal(pf.checkPlatformToken(p, NOW + 8 * 3600 * 1000), null);
  assert.equal(pf.checkPlatformToken(p, NOW + 9 * 3600 * 1000), null);
  assert.equal(pf.PLATFORM_MAX_AGE, 8 * 3600);
  // the cookie: only under /platform, never to scripts, never cross-site
  assert.deepEqual(
    { ...pf.PLATFORM_COOKIE_OPTIONS, secure: undefined },
    { httpOnly: true, secure: undefined, sameSite: "strict", path: "/platform", maxAge: 8 * 3600 },
  );
  assert.notEqual(pf.PLATFORM_COOKIE, session.COOKIE);
});

test("the platform session needs the operator account at the token's version; a bump ends it", async () => {
  const u = await users.usersReady();
  const v = (await u.account("olof"))!.version;
  const p = pf.makePlatformToken("olof", v);
  assert.deepEqual(await pf.platformSession(p, u, CFG), { name: "olof" });
  assert.equal(await pf.platformSession(p, u, null), null); // not configured
  assert.equal(await pf.platformSession(p, u, { name: "other", key: KEY }), null); // SUPER_ADMIN names someone else
  assert.equal(await pf.platformSession(pf.makePlatformToken("anna", (await u.account("anna"))!.version), u, { name: "anna", key: KEY }), null); // not an operator
  assert.equal(await pf.platformSession(undefined, u, CFG), null);
  await u.bump("olof");
  assert.equal(await pf.platformSession(p, u, CFG), null);
  assert.deepEqual(await pf.platformSession(pf.makePlatformToken("olof", v + 1), u, CFG), { name: "olof" });
});

test("config fails closed; only local dev without a secret skips the code", () => {
  const secret = base32Encode(KEY);
  assert.equal(pf.operatorConfig({ NODE_ENV: "production", SUPER_ADMIN_TOTP: secret }), null);
  assert.equal(pf.operatorConfig({ NODE_ENV: "production", SUPER_ADMIN: "olof" }), null);
  assert.equal(pf.operatorConfig({ NODE_ENV: "production", SUPER_ADMIN: "olof", SUPER_ADMIN_TOTP: "not base32!" }), null);
  assert.equal(pf.operatorConfig({ NODE_ENV: "development", SUPER_ADMIN: "olof", SUPER_ADMIN_TOTP: "GEZDGNBV" }), null);
  assert.deepEqual(pf.operatorConfig({ NODE_ENV: "production", SUPER_ADMIN: " Olof ", SUPER_ADMIN_TOTP: secret }), { name: "olof", key: KEY });
  assert.deepEqual(pf.operatorConfig({ NODE_ENV: "development", SUPER_ADMIN: "olof" }), { name: "olof", key: null });
  assert.equal(pf.reservedName("olof", { SUPER_ADMIN: "Olof" }), true);
  assert.equal(pf.reservedName("anna", { SUPER_ADMIN: "olof" }), false);
  assert.equal(pf.reservedName("anna", {}), false);
});

/* ---------- sign-in ---------- */

const PASS = "rätt häst batteri";
let ipN = 0;
const ip = () => `ip-${++ipN}`; // a fresh caller per check, so the rate limit stays out of the way

test("sign-in: right name, password and code; each code once", async () => {
  const u = await users.usersReady();
  const s = stepAt(NOW);
  const r = await pf.signIn({ name: " OLOF ", pass: PASS, code: hotp(KEY, s), ip: ip() }, u, CFG, NOW);
  assert.deepEqual(r, { ok: true, name: "olof", version: (await u.account("olof"))!.version });
  // the same code again, or an older one: refused
  assert.deepEqual(await pf.signIn({ name: "olof", pass: PASS, code: hotp(KEY, s), ip: ip() }, u, CFG, NOW), { ok: false, why: "reused-code" });
  assert.deepEqual(await pf.signIn({ name: "olof", pass: PASS, code: hotp(KEY, s - 1), ip: ip() }, u, CFG, NOW), { ok: false, why: "reused-code" });
  assert.ok((await pf.signIn({ name: "olof", pass: PASS, code: hotp(KEY, s + 1), ip: ip() }, u, CFG, NOW)).ok);
});

test("sign-in: every failure gives the same answer; only the log gets the reason", async () => {
  const u = await users.usersReady();
  const s = stepAt(NOW) + 10; // later than the steps used above
  const code = hotp(KEY, s), at = NOW + 10 * 30_000;
  await u.add("bertil", OP_PASS_HASH, users.OPERATOR); // an operator SUPER_ADMIN doesn't name
  const cases: [string, Parameters<typeof pf.signIn>[0], typeof CFG | null][] = [
    ["not-configured", { name: "olof", pass: PASS, code, ip: ip() }, null],
    ["not-operator-name", { name: "anna", pass: PASS, code, ip: ip() }, CFG],
    ["not-operator-name", { name: "bertil", pass: PASS, code, ip: ip() }, CFG],
    ["not-operator-name", { name: "x!", pass: PASS, code, ip: ip() }, CFG],
    ["unknown-name", { name: "nisse", pass: PASS, code, ip: ip() }, { name: "nisse", key: KEY }],
    ["not-operator-role", { name: "anna", pass: PASS, code, ip: ip() }, { name: "anna", key: KEY }],
    ["wrong-password", { name: "olof", pass: "fel", code, ip: ip() }, CFG],
    ["wrong-code", { name: "olof", pass: PASS, code: "000000", ip: ip() }, CFG],
    ["wrong-code", { name: "olof", pass: PASS, code: "", ip: ip() }, CFG],
    ["wrong-code", { name: "olof", pass: PASS, code: hotp(Buffer.from("another-key-another-key"), s), ip: ip() }, CFG],
  ];
  const ms: Record<string, number> = {};
  for (const [why, input, cfg] of cases) {
    const t0 = performance.now();
    const r = await pf.signIn(input, u, cfg, at);
    ms[why] = performance.now() - t0;
    assert.deepEqual(r, { ok: false, why }, why);
    // apart from the internal reason, all failures are the same value
    assert.deepEqual(Object.keys(r).sort(), ["ok", "why"], why);
  }
  // the scrypt check runs for every name: an unknown name costs about as much as a wrong password
  assert.ok(ms["unknown-name"] > ms["wrong-password"] / 3, JSON.stringify(ms));
  assert.ok(ms["not-configured"] > ms["wrong-password"] / 3, JSON.stringify(ms));
  // none of the failures used up the code
  assert.ok((await pf.signIn({ name: "olof", pass: PASS, code, ip: ip() }, u, CFG, at)).ok);
});

test("sign-in is rate-limited per IP and per name from that IP, before the password is checked", async () => {
  // no per-name ceiling from anywhere: failures from other IPs can't lock the operator out
  assert.deepEqual(pf.platformGuards("olof", "ip-x").guards.map(g => g.key), ["platform:ip:ip-x", "platform:pair:olof:ip-x"]);
  assert.deepEqual(pf.platformGuards("olof", "ip-x").forget, ["platform:pair:olof:ip-x"]);
  const u = await users.usersReady();
  const at = NOW + 100 * 30_000, from = ip();
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(await pf.signIn({ name: "olof", pass: "fel", code: "000000", ip: from }, u, CFG, at), { ok: false, why: "wrong-password" });
  }
  // locked now: even the right password and code are refused, and the code isn't used up
  const code = hotp(KEY, stepAt(at));
  assert.deepEqual(await pf.signIn({ name: "olof", pass: PASS, code, ip: from }, u, CFG, at), { ok: false, why: "rate-limited" });
  // the IP alone: 20 tries over any names
  const many = ip();
  let refused = 0;
  for (let i = 0; i < 22; i++) {
    const r = await pf.signIn({ name: "x" + "abcdefghijklmnopqrstuvw"[i], pass: "fel", code: "", ip: many }, u, CFG, at);
    if (!r.ok && r.why === "rate-limited") refused++;
  }
  assert.equal(refused, 2);
  // another caller still gets in
  assert.ok((await pf.signIn({ name: "olof", pass: PASS, code, ip: ip() }, u, CFG, at)).ok);
});

test("local dev without SUPER_ADMIN_TOTP: no code asked, the rest still checked", async () => {
  const u = await users.usersReady();
  const dev = { name: "olof", key: null };
  assert.ok((await pf.signIn({ name: "olof", pass: PASS, code: "", ip: ip() }, u, dev, NOW)).ok);
  assert.deepEqual(await pf.signIn({ name: "olof", pass: "fel", code: "", ip: ip() }, u, dev, NOW), { ok: false, why: "wrong-password" });
  // the form asks for a code except in exactly this case (a broken production config still shows it)
  assert.equal(pf.codeAsked(dev), false);
  assert.equal(pf.codeAsked(CFG), true);
  assert.equal(pf.codeAsked(null), true);
});

/* ---------- the audit log ---------- */

test("the log: no row for a refused attempt, only the operator's name kept, a failing write is not fatal", async () => {
  const { logSafely } = await import("../src/lib/platformlog");
  const fail = { ok: false as const, why: "wrong-password" as const };
  assert.equal(pf.signInLogEntry({ ok: false, why: "rate-limited" }, "olof", "h", CFG), null);
  assert.deepEqual(pf.signInLogEntry(fail, " OLOF ", "h", CFG), { event: "sign-in", name: "olof", ipHash: "h", detail: { ok: false, reason: "wrong-password" } });
  for (const typed of ["anna", "nisse", "x' OR 1=1 --", "", "hemligt-lösenord"]) {
    assert.equal(pf.signInLogEntry(fail, typed, "h", CFG)?.name, "other", typed);
  }
  assert.equal(pf.signInLogEntry(fail, "olof", "h", null)?.name, "other"); // not configured: no name is the operator's
  assert.deepEqual(pf.signInLogEntry({ ok: true, name: "olof", version: 1 }, "olof", "h", CFG)?.detail, { ok: true });
  // a write that throws is reported, not thrown; null writes nothing
  const written: unknown[] = [];
  const broken = { add: async () => { throw new Error("db down"); }, recent: async () => [], query: async () => [] };
  const ok = { add: async (e: unknown) => { written.push(e); }, recent: async () => [], query: async () => [] };
  const err = console.error; console.error = () => {};
  try { await logSafely({ event: "sign-in", name: "olof", ipHash: "h" }, broken); } finally { console.error = err; }
  await logSafely(null, ok);
  assert.deepEqual(written, []);
});

/* ---------- a coaches' account named in SUPER_ADMIN keeps the env code at /login ---------- */

test("a trainer that SUPER_ADMIN names still needs the SUPER_ADMIN_TOTP code at /login", async () => {
  const mfa = await import("../src/lib/mfa");
  const u = await users.usersReady();
  await u.add("boss", OP_PASS_HASH, "admin");
  const cfg = { name: "boss", key: KEY };
  assert.ok(await auth.coachLogin(u, "boss", PASS)); // he is a coach: /login takes his password ...
  assert.equal(pf.coachNeedsCode("boss", false, cfg), true); // ... and then asks for the code
  assert.equal(pf.coachNeedsCode("anna", false, cfg), false);
  assert.equal(pf.coachNeedsCode("anna", true, cfg), true); // his own two-factor, as before
  assert.equal(pf.coachNeedsCode("boss", false, { name: "boss", key: null }), false); // local dev without a secret
  assert.equal(pf.coachNeedsCode("boss", false, null), false);
  // the code step: the env code works once; without the env key (no own two-factor) nothing does
  const envKey = pf.coachEnvKey("boss", cfg);
  assert.deepEqual(envKey, KEY);
  const s = stepAt(NOW) + 200;
  const at = s * 30_000;
  assert.equal(await mfa.checkSecondFactor(u, "boss", hotp(KEY, s), at, null), false);
  assert.equal(await mfa.checkSecondFactor(u, "boss", hotp(KEY, s), at, envKey), true);
  assert.equal(await mfa.checkSecondFactor(u, "boss", hotp(KEY, s), at, envKey), false); // replay
  assert.equal(await mfa.checkSecondFactor(u, "boss", "000000", at, envKey), false);
  assert.ok((await u.remove("boss")).ok); // anna is the only admin again for the tests below
});

/* ---------- the coaches' app refuses the operator ---------- */

test("an operator is signed out of the coaches' app: currentUser, canSee, visible, login", async () => {
  const u = await users.usersReady();
  const v = (await u.account("olof"))!.version;
  const s = await session.checkToken(await session.makeToken("olof", v));
  assert.ok(s); // a validly signed coaches' cookie for him ...
  assert.equal(await auth.sessionUser(s, u), null); // ... is no user
  const a = await session.checkToken(await session.makeToken("anna", (await u.account("anna"))!.version));
  assert.deepEqual(await auth.sessionUser(a, u), { name: "anna", role: "admin", team: "first" });
  assert.equal(await u.teamOf("olof"), null); // the operator is in no team
  // even if handed in as a user, he sees nothing
  const op = { name: "olof", role: users.OPERATOR, team: "first" };
  assert.equal(await auth.canSee(op, "any-play"), false);
  assert.deepEqual(await auth.visible(op, [{ id: "p1" }, { id: "p2" }]), []);
  assert.equal(auth.forViewer({ shareToken: "x" }, op).shareToken, null);
  // the coaches' login: his right password is refused like a wrong one; a trainer's works
  assert.equal(await auth.coachLogin(u, "olof", PASS), null);
  assert.equal(await auth.coachLogin(u, "olof", "fel"), null);
  assert.equal((await auth.coachLogin(u, "anna", PASS))?.role, "admin");
  // never an admin, never removable or listed as one of the team's
  assert.equal(accounts.removalProblem({ name: "anna", role: "admin" }, { name: "olof", role: users.OPERATOR }), "missing");
  assert.equal(accounts.removalProblem({ name: "olof", role: users.OPERATOR }, { name: "anna", role: "admin" }), "notLoggedIn");
  assert.deepEqual(await u.remove("anna"), { ok: false, why: "last-admin" }); // the operator doesn't count as an admin
});

/* ---------- proxy, headers, /admin ---------- */

const req = (path: string, cookies: Record<string, string>) =>
  new NextRequest(new URL(path, "https://lovtac.se"), {
    headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") },
  });

test("the proxy never renews or sets the platform cookie, and leaves /platform to its page", async () => {
  const twoDaysAgo = Date.now() - 2 * 24 * 3600 * 1000;
  const oldCoach = await session.makeToken("anna", 0, twoDaysAgo);
  const platform = pf.makePlatformToken("olof", 0, Date.now() - 7 * 3600 * 1000);
  for (const path of ["/platform", "/platform/x"]) {
    const jars: Record<string, string>[] = [{}, { [pf.PLATFORM_COOKIE]: platform }, { [pf.PLATFORM_COOKIE]: platform, [session.COOKIE]: oldCoach }];
    for (const cookies of jars) {
      const r = await proxy(req(path, cookies));
      assert.equal(r.headers.get("x-middleware-next"), "1", path); // no redirect to /login
      assert.equal(r.headers.get("set-cookie"), null, path);
    }
  }
  // elsewhere only the coaches' cookie is renewed
  const r = await proxy(req("/konton", { [pf.PLATFORM_COOKIE]: platform, [session.COOKIE]: oldCoach }));
  const set = r.headers.get("set-cookie") ?? "";
  assert.match(set, new RegExp(`^${session.COOKIE}=`));
  assert.ok(!set.includes(pf.PLATFORM_COOKIE));
});

test("/admin is gone: 404 signed in or not, and no route left", async () => {
  for (const path of ["/admin", "/admin/", "/admin/x"]) {
    assert.equal((await proxy(req(path, {}))).status, 404, path);
    assert.equal((await proxy(req(path, { [session.COOKIE]: await session.makeToken("anna", 0) }))).status, 404, path);
  }
  assert.equal(existsSync(join(REPO, "src/app/admin")), false);
  assert.equal(existsSync(join(REPO, "src/lib/superadmin.ts")), false);
  // a folder named like it is not caught
  assert.notEqual((await proxy(req("/administration", {}))).status, 404);
});

test("/platform responses: noindex and no-store (framing is already forbidden everywhere)", async () => {
  const cfg = (await import("../next.config")).default;
  const rules = await cfg.headers!();
  const get = (source: string, key: string) => rules.find(r => r.source === source)?.headers.find(h => h.key === key)?.value;
  for (const source of ["/platform", "/platform/:path*"]) {
    assert.equal(get(source, "X-Robots-Tag"), "noindex, nofollow");
    assert.equal(get(source, "Cache-Control"), "no-store");
  }
  assert.match(get("/:path*", "Content-Security-Policy") ?? "", /frame-ancestors 'none'/);
});
