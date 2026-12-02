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
  assert.equal(SCRYPT.N, 2 ** 17);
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
  assert.deepEqual(await u.credentials("rolf"), { hash: "ny", version: v, twoFactor: false });
  assert.equal(await u.rehash("saknas", "gammal", "ny"), false);
});

test("the team link is stored, replaced and closed", async () => {
  const u = await usersReady();
  assert.equal(await u.teamLink(), null);
  await u.setTeamLink("a".repeat(24));
  assert.equal(await u.teamLink(), "a".repeat(24));
  await u.setTeamLink(null);
  assert.equal(await u.teamLink(), null);
});

test("the team account keeps its role", async () => {
  const u = await usersReady();
  const v = await u.add("laget", "h", "team");
  assert.ok(v != null);
  assert.equal((await u.account("laget"))?.role, "team");
  // removing it as the team account works (no admin rules apply)
  assert.equal((await u.remove("laget", { version: v, role: "team" })).ok, true);
});

test("the plays shared with the team are stored as a list of ids", async () => {
  const u = await usersReady();
  assert.deepEqual(await u.teamPlays(), []);
  await u.setTeamPlays(["a", "b"]);
  assert.deepEqual(await u.teamPlays(), ["a", "b"]);
  await u.setTeamPlays([]);
  assert.deepEqual(await u.teamPlays(), []);
});

test("the team name is stored", async () => {
  const u = await usersReady();
  assert.equal(await u.teamName(), null);
  await u.setTeamName("Surte BK Vildkatterna");
  assert.equal(await u.teamName(), "Surte BK Vildkatterna");
});
