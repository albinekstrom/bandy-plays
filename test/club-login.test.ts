import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clubLoginCases, PASS, type Ctx } from "./support/club-login-cases";

/* The club login on the file store; the pure parts (coachNames.ts) first. The same cases
   run on SQL in club-login-sql.test.ts. */
process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
let ctx: Ctx;

before(async () => {
  delete process.env.DATABASE_URL;
  delete process.env.APP_PASSWORD;
  delete process.env.SUPER_ADMIN;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-club-login-")));
  const users = await import("../src/lib/users");
  const hash = await users.hashPassword(PASS);
  // the store as it is before display names (the first team is made by usersReady)
  mkdirSync(".data");
  writeFileSync(join(".data", "users.json"), JSON.stringify([
    { name: "daniel", hash, role: "admin", ver: 0 },
    { name: "erik", hash, role: "player", ver: 0 },
    { name: "laget", hash, role: "team", ver: 3 },
    { name: "olof", hash, role: "operator", ver: 0 },
  ]));
  ctx = {
    users, u: await users.usersReady(),
    auth: await import("../src/lib/auth"), cl: await import("../src/lib/clubLogin"),
    names: await import("../src/lib/coachNames"), teams: await import("../src/lib/teams"),
  };
});

test("display names: normalised, 2–40 letters (any script), nothing <Rich> reads as markup", async () => {
  const { normalDisplay, displayKey, typedKey } = await import("../src/lib/coachNames");
  assert.equal(normalDisplay("  Albin \t Ekström "), "Albin Ekström");
  assert.equal(normalDisplay("Ann-Marie O’Brien Jr."), "Ann-Marie O'Brien Jr.");
  assert.equal(normalDisplay("Zoë"), "Zoë");
  assert.equal(normalDisplay("Zoë"), "Zoë"); // NFC
  assert.equal(normalDisplay("Łukasz Żółć"), "Łukasz Żółć");
  for (const bad of ["", "A", " a ", "R2D2", "**Bo**", "[Bo](/x)", "Bo (tränare)", "-Bo", "a".repeat(41), "Bo\u0000"]) assert.equal(normalDisplay(bad), null, bad);
  assert.equal(displayKey("Albin EKSTRÖM"), "albin ekström");
  assert.equal(typedKey(" ALBIN   ekström"), "albin ekström");
  assert.equal(typedKey("daniel"), "daniel"); // an internal name is its own key
});

test("internal names from display names: letters only, within NAME_RE, then random suffixes", async () => {
  const { nameCandidates, nameLetters } = await import("../src/lib/coachNames");
  const { NAME_RE } = await import("../src/lib/users");
  assert.equal(nameLetters("Albin Ekström"), "albinekström");
  assert.equal(nameLetters("José Øberg-Æsir"), "joseobergaesir");
  const c = nameCandidates("Maximilian Alexandersson-Lindqvist");
  assert.equal(c[0], "maximilianalexanders");
  assert.ok(c.length === 5 && c.every(n => NAME_RE.test(n)) && new Set(c).size === 5);
  assert.ok(c[1].startsWith("maximilianal"));
  assert.ok(nameCandidates("李小龍").every(n => NAME_RE.test(n))); // no a–ö letters: a fallback
  assert.equal(nameCandidates("Bo")[0], "bo");
});

test("club labels: the name, the country where two share it, a number where that is the same too", async () => {
  const { clubChoices, clubByLabel } = await import("../src/lib/coachNames");
  const c = clubChoices([
    { id: "1", name: "Surte BK", country: "SE" },
    { id: "2", name: "IFK", country: "SE" },
    { id: "3", name: "ifk", country: "FI" },
    { id: "4", name: "Vetlanda", country: "SE" },
    { id: "5", name: "Vetlanda", country: "SE" },
  ]);
  assert.deepEqual(c.map(x => x.label), ["Surte BK", "IFK (SE)", "ifk (FI)", "Vetlanda (SE 1)", "Vetlanda (SE 2)"]);
  assert.equal(clubByLabel(c, "  surte   bk ")?.id, "1");
  assert.equal(clubByLabel(c, "IFK (fi)")?.id, "3");
  assert.equal(clubByLabel(c, "IFK"), null);
  assert.equal(clubByLabel(c, ""), null);
});

clubLoginCases(() => ctx, "file");

test("file: an operator and a team account are never listed as a club's coaches", async () => {
  const { u, teams } = ctx;
  const club = await u.createClub("Tomma BK", "SE");
  const T = await u.createTeam({ name: "Tomma BK A", clubId: club });
  await u.add("lagabcdefgh", "h", "team", T.id);
  assert.ok(!(await u.loginClubs()).some(c => c.id === club));
  assert.ok((await u.loginClubs()).some(c => c.id === teams.FIRST_CLUB));
});
