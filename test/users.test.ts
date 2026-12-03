import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The file store keeps its data under process.cwd()/.data, so run in a scratch directory.
let usersReady: typeof import("../src/lib/users").usersReady;
before(async () => {
  delete process.env.DATABASE_URL;
  delete process.env.APP_PASSWORD;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-users-")));
  ({ usersReady } = await import("../src/lib/users"));
});

test("a password change over a revoked session version is refused", async () => {
  const u = await usersReady();
  const v = await u.add("erik", "h1", "player");
  assert.ok(v != null);
  await u.bump("erik"); // "log out everywhere" lands between check and write
  assert.deepEqual(await u.setHash("erik", "h2", { version: v }), { ok: false, why: "changed" });
  assert.equal((await u.credentials("erik"))?.hash, "h1");
  const now = (await u.account("erik"))!.version;
  const r = await u.setHash("erik", "h3", { version: now });
  assert.deepEqual(r, { ok: true, version: now + 1 });
});

test("a player promoted meanwhile is neither reset nor removed", async () => {
  const u = await usersReady();
  await u.add("anna", "a", "admin");
  const v = (await u.add("olle", "o1", "player"))!;
  const p = await u.setRole("olle", "admin"); // another admin promotes him
  assert.ok(p.ok);
  assert.deepEqual(await u.setHash("olle", "x", { version: v, role: "player" }), { ok: false, why: "changed" });
  assert.deepEqual(await u.remove("olle", { version: v, role: "player" }), { ok: false, why: "changed" });
  assert.equal((await u.account("olle"))?.role, "admin");
  assert.equal((await u.credentials("olle"))?.hash, "o1");
});

test("an unchanged player is reset and removed; a missing one is missing", async () => {
  const u = await usersReady();
  const v = (await u.add("lisa", "l1", "player"))!;
  const r = await u.setHash("lisa", "l2", { version: v, role: "player" });
  assert.ok(r.ok);
  assert.ok((await u.remove("lisa", { version: v + 1, role: "player" })).ok);
  assert.deepEqual(await u.remove("lisa", { version: v + 1 }), { ok: false, why: "missing" });
});

test("new passwords are at most 128 characters", async () => {
  const { passwordProblem, MAX_PASSWORD } = await import("../src/lib/password");
  const { sv: t } = await import("../src/lib/i18n/sv");
  assert.equal(MAX_PASSWORD, 128);
  assert.equal(passwordProblem("k7m4qx9p".repeat(16), "erik", t), null);
  assert.equal(passwordProblem("k7m4qx9p".repeat(16) + "z", "erik", t), t.errors.passwordLong(128));
});

test("scrypt: new hashes carry their cost; old-format hashes still verify and ask for a rehash", async () => {
  const { hashPassword, checkPassword, needsRehash, SCRYPT } = await import("../src/lib/users");
  const fresh = await hashPassword("rätt lösen");
  const [kind, N, r, p, salt, hash] = fresh.split("$");
  assert.deepEqual([kind, Number(N), Number(r), Number(p)], ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p]);
  assert.deepEqual({ ...SCRYPT }, { N: 2 ** 16, r: 8, p: 2 }); // OWASP: 64 MiB, same work as N=2^17, p=1
  assert.equal(Buffer.from(salt, "base64").length, 16);
  assert.equal(Buffer.from(hash, "base64").length, 64);
  assert.equal(await checkPassword("rätt lösen", fresh), true);
  assert.equal(await checkPassword("fel lösen", fresh), false);
  assert.equal(needsRehash(fresh), false);
  // a hash in the old format (Node's default cost, no parameters stored), as accounts have today
  const { scryptSync, randomBytes } = await import("node:crypto");
  const s = randomBytes(16);
  const old = ["scrypt", s.toString("base64"), scryptSync("gammalt lösen", s, 64).toString("base64")].join("$");
  assert.equal(await checkPassword("gammalt lösen", old), true);
  assert.equal(await checkPassword("annat", old), false);
  assert.equal(needsRehash(old), true);
  // hashes written at the earlier cost (N=2^17, r=8, p=1) still verify and are brought to today's
  const before = await hashPassword("förra lösen", { N: 2 ** 17, r: 8, p: 1 });
  assert.equal(await checkPassword("förra lösen", before), true);
  assert.equal(needsRehash(before), true);
  // a stored cost out of bounds is refused, never run
  assert.equal(await checkPassword("x", ["scrypt", 2 ** 24, 8, 1, salt, hash].join("$")), false);
  assert.equal(await checkPassword("x", "scrypt$3$8$1$AAAA$AAAA"), false);
  assert.equal(await checkPassword("x", "bcrypt$x$y"), false);
});

test("rehash replaces only the hash that was checked and logs nobody out", async () => {
  const u = await usersReady();
  const v = (await u.add("rolf", "gammal", "admin"))!;
  assert.equal(await u.rehash("rolf", "annan", "ny"), false); // changed meanwhile: left alone
  assert.equal(await u.rehash("rolf", "gammal", "ny"), true);
  assert.deepEqual(await u.credentials("rolf"), { hash: "ny", version: v, twoFactor: false, role: "admin" });
  assert.equal(await u.rehash("saknas", "gammal", "ny"), false);
});

test("the team link is stored, replaced and closed", async () => {
  const u = await usersReady();
  assert.equal(await u.teamLink("first"), null);
  await u.setTeamLink("first", "a".repeat(24));
  assert.equal(await u.teamLink("first"), "a".repeat(24));
  assert.equal(await u.teamByLink("a".repeat(24)), "first");
  await u.setTeamLink("first", null);
  assert.equal(await u.teamLink("first"), null);
  assert.equal(await u.teamByLink("a".repeat(24)), null);
});

test("the team account keeps its role", async () => {
  const u = await usersReady();
  const v = await u.add("laget", "h", "team");
  assert.ok(v != null);
  assert.equal((await u.account("laget"))?.role, "team");
  assert.deepEqual(await u.teamAccount("first"), { name: "laget", version: v });
  // removing it as the team account works (no admin rules apply)
  assert.equal((await u.remove("laget", { version: v, role: "team" })).ok, true);
});

test("the plays shared with the team are stored as a list of ids", async () => {
  const u = await usersReady();
  assert.deepEqual(await u.teamPlays("first"), []);
  await u.setTeamPlays("first", ["a", "b"]);
  assert.deepEqual(await u.teamPlays("first"), ["a", "b"]);
  await u.setTeamPlays("first", []);
  assert.deepEqual(await u.teamPlays("first"), []);
});

test("the team name is stored (the first team's starts as Surte BK Vildkatterna)", async () => {
  const u = await usersReady();
  assert.equal(await u.teamName("first"), "Surte BK Vildkatterna");
  await u.setTeamName("first", "Surte BK P14");
  assert.equal(await u.teamName("first"), "Surte BK P14");
  assert.equal(await u.teamName("nope"), null);
});

test("login check: an unknown name costs as much as an account, with an old or a current hash", async () => {
  const { verifyLogin, SCRYPT } = await import("../src/lib/users");
  // a stub for checkPassword that adds up the scrypt work (N * r * p) of each hash it checks
  let spent = 0;
  const check = async (pw: string, stored: string) => {
    const p = stored.split("$");
    spent += p.length === 3 ? 2 ** 14 * 8 * 1 : p.length === 6 ? Number(p[1]) * Number(p[2]) * Number(p[3]) : 0;
    return pw === "rätt";
  };
  const cost = async (stored: string | null, pw = "fel") => { spent = 0; const ok = await verifyLogin(pw, stored, check); return { ok, spent }; };
  const today = SCRYPT.N * SCRYPT.r * SCRYPT.p;
  const current = ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, "c2FsdA==", "aGFzaA=="].join("$");
  const old = ["scrypt", "c2FsdA==", "aGFzaA=="].join("$");
  const before = ["scrypt", 2 ** 17, 8, 1, "c2FsdA==", "aGFzaA=="].join("$");
  assert.deepEqual(await cost(null), { ok: false, spent: today }); // unknown name: the dummy
  assert.deepEqual(await cost(current), { ok: false, spent: today });
  assert.deepEqual(await cost(before), { ok: false, spent: today }); // same work as today's, no padding
  // the old format alone is 1/8 of today's work: a wrong password is padded to at least today's
  const o = await cost(old);
  assert.equal(o.ok, false);
  assert.ok(o.spent >= today && o.spent <= today * 1.25, `old: ${o.spent} vs ${today}`);
  // a hash we can't read costs a dummy too, never nothing
  assert.deepEqual(await cost("bcrypt"), { ok: false, spent: today });
  // a right password is not padded (login rehashes it at today's cost instead)
  assert.deepEqual(await cost(old, "rätt"), { ok: true, spent: 2 ** 17 });
  assert.deepEqual(await cost(current, "rätt"), { ok: true, spent: today });
});
