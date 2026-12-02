import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hotp, stepAt } from "../src/lib/totp";

process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
let mfa: typeof import("../src/lib/mfa");
let usersReady: typeof import("../src/lib/users").usersReady;
before(async () => {
  delete process.env.DATABASE_URL;
  delete process.env.APP_PASSWORD;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-mfa-")));
  mfa = await import("../src/lib/mfa");
  ({ usersReady } = await import("../src/lib/users"));
});

const NOW = 1_700_000_000_000;

/** A trainer with two-factor on; returns his key, backup codes and session version. */
async function trainerWith2fa(name: string) {
  const u = await usersReady();
  const v = (await u.add(name, "h", "admin"))!;
  const key = mfa.newTotpSecret();
  const sealed = mfa.sealSecret(key, name);
  assert.equal(await u.setupTwoFactor(name, sealed), true);
  const codes = mfa.newBackupCodes();
  const r = await u.enableTwoFactor(name, sealed, stepAt(NOW) - 5, codes.map(c => mfa.backupHash(name, c)!), { version: v });
  assert.ok(r.ok);
  return { u, key, codes, version: r.version };
}

test("the secret is sealed: round-trips, and tampering or moving it is detected", () => {
  const key = mfa.newTotpSecret();
  assert.equal(key.length, 20);
  const sealed = mfa.sealSecret(key, "anna");
  assert.match(sealed, /^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
  assert.notEqual(mfa.sealSecret(key, "anna"), sealed); // fresh IV every time
  assert.deepEqual(mfa.openSecret(sealed, "anna"), key);
  const [v, iv, ct, tag] = sealed.split(".");
  const flip = (s: string) => { const b = Buffer.from(s, "base64url"); b[0] ^= 1; return b.toString("base64url"); };
  for (const bad of [
    `${v}.${flip(iv)}.${ct}.${tag}`, `${v}.${iv}.${flip(ct)}.${tag}`, `${v}.${iv}.${ct}.${flip(tag)}`,
    `${v}.${iv}.${ct}.${Buffer.from(tag, "base64url").subarray(0, 8).toString("base64url")}`, // short tag
    `v2.${iv}.${ct}.${tag}`, `${v}.${iv}.${ct}`, "", "garbage",
  ]) assert.equal(mfa.openSecret(bad, "anna"), null, bad);
  assert.equal(mfa.openSecret(null, "anna"), null);
  assert.equal(mfa.openSecret(sealed, "erik"), null); // another account's row
  assert.equal(mfa.openSecret(sealed, "anna", "another-secret-another-secret-12345"), null); // AUTH_SECRET changed
});

test("backup codes: 8, unique, hashed per account; each works once", async () => {
  const { u, codes } = await trainerWith2fa("berit");
  assert.equal(codes.length, 8);
  assert.equal(new Set(codes).size, 8);
  assert.equal((await u.twoFactor("berit"))?.backups, 8);
  const h = mfa.backupHash("berit", codes[0])!;
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(mfa.backupHash("berit", codes[0].toUpperCase().replace("-", " ")), h); // as typed
  assert.notEqual(mfa.backupHash("other", codes[0]), h);
  assert.equal(mfa.backupHash("berit", "123456"), null);

  assert.deepEqual(await mfa.checkSecondFactor(u, "berit", codes[0], null, NOW), { superAdmin: false });
  assert.equal(await mfa.checkSecondFactor(u, "berit", codes[0], null, NOW), null); // used
  assert.equal((await u.twoFactor("berit"))?.backups, 7);
  // two requests with the same code: one wins
  const both = await Promise.all([1, 2].map(() => mfa.checkSecondFactor(u, "berit", codes[1], null, NOW)));
  assert.equal(both.filter(Boolean).length, 1);
  assert.equal(await mfa.checkSecondFactor(u, "berit", "abcde-fghjk", null, NOW), null);
  // another account's code doesn't work here
  const other = await trainerWith2fa("cilla");
  assert.equal(await mfa.checkSecondFactor(u, "berit", other.codes[0], null, NOW), null);
});

test("a TOTP code works once; older ones are refused", async () => {
  const { u, key } = await trainerWith2fa("doris");
  const s = stepAt(NOW);
  assert.deepEqual(await mfa.checkSecondFactor(u, "doris", hotp(key, s), null, NOW), { superAdmin: false });
  assert.equal(await mfa.checkSecondFactor(u, "doris", hotp(key, s), null, NOW), null); // replay
  assert.equal(await mfa.checkSecondFactor(u, "doris", hotp(key, s - 1), null, NOW), null); // older
  assert.equal(await mfa.checkSecondFactor(u, "doris", hotp(key, s + 2), null, NOW), null); // two steps ahead
  assert.deepEqual(await mfa.checkSecondFactor(u, "doris", hotp(key, s + 1), null, NOW), { superAdmin: false });
  assert.equal((await u.twoFactor("doris"))?.step, s + 1);
});

test("login of an account with two-factor needs the code; off again, it doesn't", async () => {
  const u = await usersReady();
  const v = (await u.add("evert", "h", "admin"))!;
  assert.equal((await u.credentials("evert"))?.twoFactor, false);
  assert.equal(mfa.loginNeedsCode("evert", false, null), false);
  // a setup alone (not confirmed) changes nothing
  const key = mfa.newTotpSecret(), sealed = mfa.sealSecret(key, "evert");
  assert.equal(await u.setupTwoFactor("evert", sealed), true);
  assert.equal((await u.credentials("evert"))?.twoFactor, false);
  assert.equal(await mfa.checkSecondFactor(u, "evert", hotp(key, stepAt(NOW)), null, NOW), null);
  // switching on: only over the version seen and the secret set up; ends sessions
  assert.deepEqual(await u.enableTwoFactor("evert", sealed, 1, [], { version: v - 1 }), { ok: false, why: "changed" });
  assert.deepEqual(await u.enableTwoFactor("evert", mfa.sealSecret(key, "evert"), 1, [], { version: v }), { ok: false, why: "changed" });
  const on = await u.enableTwoFactor("evert", sealed, 1, [], { version: v });
  assert.deepEqual(on, { ok: true, version: v + 1 });
  assert.equal(await u.setupTwoFactor("evert", mfa.sealSecret(key, "evert")), false); // no new setup while on
  const cred = (await u.credentials("evert"))!;
  assert.equal(cred.twoFactor, true);
  assert.equal(mfa.loginNeedsCode("evert", cred.twoFactor, null), true);
  for (const bad of ["", "12345", "abcdef", "1234567"]) assert.equal(await mfa.checkSecondFactor(u, "evert", bad, null, NOW), null, bad);
  // off: ends sessions, forgets the secret
  assert.deepEqual(await u.disableTwoFactor("evert", { version: v }), { ok: false, why: "changed" });
  assert.deepEqual(await u.disableTwoFactor("evert", { version: v + 1 }), { ok: true, version: v + 2 });
  assert.deepEqual(await u.twoFactor("evert"), { secret: null, on: false, step: null, backups: 0 });
  assert.equal((await u.credentials("evert"))?.twoFactor, false);
});

test("the team account and old player accounts can't set it up", async () => {
  const u = await usersReady();
  await u.add("laget", "h", "team");
  await u.add("pelle", "h", "player");
  for (const name of ["laget", "pelle", "nobody"]) assert.equal(await u.setupTwoFactor(name, mfa.sealSecret(mfa.newTotpSecret(), name)), false, name);
});

test("super-admin: the env secret's code marks him super-admin, his own code doesn't", async () => {
  const { u, key } = await trainerWith2fa("boss");
  const envKey = Buffer.from("12345678901234567890");
  const cfg = { name: "boss", key: envKey };
  const s = stepAt(NOW);
  assert.equal(mfa.loginNeedsCode("boss", false, cfg), true);
  assert.deepEqual(await mfa.checkSecondFactor(u, "boss", hotp(envKey, s), cfg, NOW), { superAdmin: true });
  assert.deepEqual(await mfa.checkSecondFactor(u, "boss", hotp(key, s), cfg, NOW), { superAdmin: false });
  // turning his own off needs his own code: the env code is not accepted there (cfg null)
  assert.equal(await mfa.checkSecondFactor(u, "boss", hotp(envKey, s + 1), null, NOW), null);
});
