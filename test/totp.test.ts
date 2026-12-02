import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { base32Decode, base32Encode, hotp, totp, totpKey, verifyTotp, stepAt, otpauthUri } from "../src/lib/totp";

process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
let tf: typeof import("../src/lib/twofactor");
let usersReady: typeof import("../src/lib/users").usersReady;
before(async () => {
  delete process.env.DATABASE_URL;
  delete process.env.APP_PASSWORD;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-totp-")));
  tf = await import("../src/lib/twofactor");
  ({ usersReady } = await import("../src/lib/users"));
});

// RFC 6238 appendix B, SHA1 (8 digits, key "12345678901234567890")
const RFC_KEY = Buffer.from("12345678901234567890");
const VECTORS: [number, string][] = [
  [59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"],
  [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"],
];

test("RFC 6238 SHA1 test vectors", () => {
  for (const [t, code] of VECTORS) {
    assert.equal(totp(RFC_KEY, t * 1000, 8), code, `T=${t}`);
    assert.equal(totp(RFC_KEY, t * 1000), code.slice(-6), `T=${t}, 6 digits`);
  }
  // RFC 4226 appendix D, counter 0 and 9
  assert.equal(hotp(RFC_KEY, 0), "755224");
  assert.equal(hotp(RFC_KEY, 9), "520489");
});

test("base32 round-trips; secrets under 128 bits or not base32 are refused", () => {
  assert.equal(base32Encode(RFC_KEY), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.deepEqual(base32Decode("gezd gnbv-gy3t qojq gezd gnbv gy3t qojq"), RFC_KEY);
  assert.equal(base32Decode("ABC1"), null);
  assert.equal(base32Decode(""), null);
  assert.deepEqual(totpKey("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"), RFC_KEY);
  assert.equal(totpKey("GEZDGNBVGY3TQOJQ"), null); // 10 bytes
  assert.equal(totpKey(undefined), null);
  assert.match(otpauthUri("ABC", "anna", "Lovtac"), /^otpauth:\/\/totp\/Lovtac:anna\?secret=ABC&issuer=Lovtac/);
});

test("a code is accepted one step either side, not two", () => {
  const now = 1_700_000_000_000, s = stepAt(now);
  for (const d of [-1, 0, 1]) assert.equal(verifyTotp(RFC_KEY, hotp(RFC_KEY, s + d), now), s + d, `step ${d}`);
  for (const d of [-2, 2]) assert.equal(verifyTotp(RFC_KEY, hotp(RFC_KEY, s + d), now), null, `step ${d}`);
  for (const bad of ["", "12345", "1234567", "abcdef", hotp(RFC_KEY, s) + " "]) assert.equal(verifyTotp(RFC_KEY, bad, now), null, bad);
});

test("replay: a code at or before the last accepted step is refused", async () => {
  const now = 1_700_000_000_000, s = stepAt(now);
  assert.equal(verifyTotp(RFC_KEY, hotp(RFC_KEY, s), now, s), null);
  assert.equal(verifyTotp(RFC_KEY, hotp(RFC_KEY, s - 1), now, s), null);
  assert.equal(verifyTotp(RFC_KEY, hotp(RFC_KEY, s + 1), now, s), s + 1);
  // the stored step is taken atomically and only moves forward
  const u = await usersReady();
  assert.equal(await u.totpStep("boss"), null);
  assert.equal(await u.takeTotpStep("boss", s), true);
  const twice = await Promise.all([u.takeTotpStep("boss", s + 1), u.takeTotpStep("boss", s + 1)]);
  assert.deepEqual(twice.sort(), [false, true]);
  assert.equal(await u.takeTotpStep("boss", s), false);
  assert.equal(await u.totpStep("boss"), s + 1);
  assert.equal(await u.totpStep("other"), null);
});

test("the pending cookie round-trips; tampered or expired ones are rejected", () => {
  const now = 1_700_000_000_000;
  const p = tf.makePending("boss", 7, now);
  assert.deepEqual(tf.checkPending(p, now), { name: "boss", version: 7 });
  assert.deepEqual(tf.checkPending(p, now + (tf.PENDING_MAX_AGE - 1) * 1000), { name: "boss", version: 7 });
  assert.equal(tf.checkPending(p, now + (tf.PENDING_MAX_AGE + 1) * 1000), null);
  const [name, exp, ver, sig] = p.split(".");
  const flip = (x: string) => x.replace(/.$/, c => (c === "0" ? "1" : "0"));
  for (const bad of [`anna.${exp}.${ver}.${sig}`, `${name}.${Number(exp) + 600}.${ver}.${sig}`, `${name}.${exp}.8.${sig}`,
    `${name}.${exp}.${ver}.${flip(sig)}`, `${name}.${exp}.${sig}`, "", undefined, "a.b.c.d"]) {
    assert.equal(tf.checkPending(bad, now), null, String(bad));
  }
  // a session cookie is not a pending cookie (different HMAC domain)
  assert.equal(tf.checkPending(`${name}.${exp}.${ver}.${"0".repeat(64)}`, now), null);
});

test("config fails closed; only local dev without a secret skips the code", () => {
  const secret = base32Encode(RFC_KEY);
  assert.equal(tf.superAdminConfig({ NODE_ENV: "production", SUPER_ADMIN_TOTP: secret }), null);
  assert.equal(tf.superAdminConfig({ NODE_ENV: "production", SUPER_ADMIN: "boss" }), null);
  assert.equal(tf.superAdminConfig({ NODE_ENV: "production", SUPER_ADMIN: "boss", SUPER_ADMIN_TOTP: "not base32!" }), null);
  assert.equal(tf.superAdminConfig({ NODE_ENV: "development", SUPER_ADMIN: "boss", SUPER_ADMIN_TOTP: "GEZDGNBV" }), null);
  assert.deepEqual(tf.superAdminConfig({ NODE_ENV: "production", SUPER_ADMIN: " Boss ", SUPER_ADMIN_TOTP: secret }), { name: "boss", key: RFC_KEY });
  assert.deepEqual(tf.superAdminConfig({ NODE_ENV: "development", SUPER_ADMIN: "boss" }), { name: "boss", key: null });
});

test("isSuperAdmin: false without the verified flag for this exact session", () => {
  const cfg = { name: "boss", key: RFC_KEY };
  const me = { name: "boss", role: "admin" };
  const session = "boss.9999999999.3." + "a".repeat(64);
  const flag = tf.verifiedFlag(session, RFC_KEY);
  assert.equal(tf.superAdminOk(cfg, me, session, flag), true);
  assert.equal(tf.superAdminOk(cfg, me, session, undefined), false);
  assert.equal(tf.superAdminOk(cfg, me, session, ""), false);
  assert.equal(tf.superAdminOk(cfg, me, session, "0".repeat(64)), false);
  assert.equal(tf.superAdminOk(cfg, me, "boss.9999999999.4." + "a".repeat(64), flag), false); // another session
  assert.equal(tf.superAdminOk({ name: "boss", key: Buffer.from("another-key-another-key") }, me, session, flag), false); // rotated secret
  assert.equal(tf.superAdminOk(cfg, { name: "anna", role: "admin" }, session, flag), false);
  assert.equal(tf.superAdminOk(cfg, { name: "boss", role: "team" }, session, flag), false);
  assert.equal(tf.superAdminOk(cfg, null, session, flag), false);
  assert.equal(tf.superAdminOk(null, me, session, flag), false);
  // local dev without a secret: no flag needed
  assert.equal(tf.superAdminOk({ name: "boss", key: null }, me, session, undefined), true);
});

test("only the super-admin's login gets the code step; everyone else logs in as before", () => {
  const cfg = { name: "boss", key: RFC_KEY };
  assert.equal(tf.needsSecondFactor("boss", cfg), true);
  for (const name of ["anna", "laget", "daniel", "bos", "bossy"]) assert.equal(tf.needsSecondFactor(name, cfg), false, name);
  assert.equal(tf.needsSecondFactor("boss", { name: "boss", key: null }), false); // dev without secret
  assert.equal(tf.needsSecondFactor("boss", null), false); // not configured
});
