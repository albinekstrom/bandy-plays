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

test("display names: NFKC, 2–40 Latin letters (with up to two marks each), nothing invisible, nothing <Rich> reads as markup", async () => {
  const { normalDisplay, displayKey, typedKey } = await import("../src/lib/coachNames");
  assert.equal(normalDisplay("  Albin \t Ekström "), "Albin Ekström");
  assert.equal(normalDisplay("Ann-Marie O\u2019Brien Jr."), "Ann-Marie O'Brien Jr.");
  assert.equal(normalDisplay("Zoe\u0308"), "Zoë"); // composed
  assert.equal(normalDisplay("\uFF24aniel"), "Daniel"); // a full-width D is a D (NFKC)
  assert.equal(normalDisplay("Łukasz Żółć"), "Łukasz Żółć");
  assert.equal(normalDisplay("Bjørn Ødegård"), "Bjørn Ødegård");
  const bad = ["", "A", " a ", "R2D2", "**Bo**", "[Bo](/x)", "Bo (tränare)", "-Bo", "a".repeat(41), "Bo\u0000",
    "Daniel\u3164", "\u3164\u3164", "D\u0430niel", "A" + "\u0338".repeat(4), "Da\u200Bniel", "Dan\u00ADiel", "Da\u034Fniel",
    "\u115F\u1160Bo", "Bo\uFFA0", "李小龍", "Дмитрий"];
  for (const b of bad) assert.equal(normalDisplay(b), null, JSON.stringify(b));
  assert.equal(displayKey("Albin EKSTRÖM"), "albin ekström");
  assert.equal(typedKey(" ALBIN   ekström"), "albin ekström");
  assert.equal(typedKey("daniel"), "daniel"); // an internal name is its own key
});

test("internal names from display names: letters within NAME_RE, always with a random part", async () => {
  const { nameCandidates, nameLetters } = await import("../src/lib/coachNames");
  const { NAME_RE } = await import("../src/lib/users");
  assert.equal(nameLetters("Albin Ekström"), "albinekström");
  assert.equal(nameLetters("José Øberg-Æsir"), "joseobergaesir");
  const c = nameCandidates("Maximilian Alexandersson-Lindqvist");
  assert.ok(c.length === 5 && c.every(n => NAME_RE.test(n) && n.length === 20 && n.startsWith("maximilianalex")) && new Set(c).size === 5);
  // never the bare letters, so a removed account's name (still on old comments) is never handed out again
  assert.ok(nameCandidates("Bo").every(n => /^bo[a-z]{6}$/.test(n)));
  assert.ok(nameCandidates("Ö").every(n => /^tranare[a-z]{6}$/.test(n))); // too few letters: a fallback
});

test("passwords: a name once or twice with only digits or signs around it is refused, by display name too", async () => {
  const { passwordProblem } = await import("../src/lib/password");
  const { sv: t } = await import("../src/lib/i18n/sv");
  const common = t.errors.passwordCommon;
  assert.equal(passwordProblem("Anna Berg1", "Anna Berg", t), common);
  assert.equal(passwordProblem("annaberg!!", ["annabergxyzabc", "Anna Berg"], t), common);
  assert.equal(passwordProblem("Ekström-2024", "Albin Ekström", t), null); // only part of the name
  assert.equal(passwordProblem("daniel123", "daniel", t), common);
  assert.equal(passwordProblem("DanielDaniel", ["daniel", "Daniel Andersson"], t), common);
  assert.equal(passwordProblem("DanielAndersson7", ["daniel", "Daniel Andersson"], t), common);
  assert.equal(passwordProblem("bo-and-a-long-one", "Bo", t), null);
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
