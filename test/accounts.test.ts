import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removalProblem } from "../src/lib/accounts";

// The file store keeps its data under process.cwd()/.data, so run in a scratch directory.
let usersReady: typeof import("../src/lib/users").usersReady;
before(async () => {
  delete process.env.DATABASE_URL;
  delete process.env.APP_PASSWORD;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-accounts-")));
  ({ usersReady } = await import("../src/lib/users"));
});

const coach = (name: string) => ({ name, role: "admin" as const });
const team = { name: "laget", role: "team" as const };

test("the team account can't remove anyone, not even itself", () => {
  assert.equal(removalProblem(team, coach("anna")), "onlyAdmin");
  assert.equal(removalProblem(team, { name: "olle", role: "player" }), "onlyAdmin");
  assert.equal(removalProblem(team, team), "onlyAdmin");
});

test("a trainer removes another trainer, an old player or himself; never the team account", () => {
  assert.equal(removalProblem(coach("anna"), coach("erik")), null);
  assert.equal(removalProblem(coach("anna"), { name: "olle", role: "player" }), null);
  assert.equal(removalProblem(coach("anna"), coach("anna")), null);
  assert.equal(removalProblem(coach("anna"), team), "teamAccount");
  assert.equal(removalProblem(coach("anna"), null), "missing");
  assert.equal(removalProblem(null, coach("anna")), "notLoggedIn");
});

test("an old player account may only remove itself", () => {
  const olle = { name: "olle", role: "player" as const };
  assert.equal(removalProblem(olle, olle), null);
  assert.equal(removalProblem(olle, coach("anna")), "onlyAdmin");
});

test("the last trainer can't be removed, by himself or anyone", async () => {
  const u = await usersReady();
  const va = (await u.add("anna", "a", "admin"))!;
  assert.deepEqual(await u.remove("anna", { version: va, role: "admin" }), { ok: false, why: "last-admin" });
  // with a second trainer, one of them can go; then the other is the last again
  const ve = (await u.add("erik", "e", "admin"))!;
  assert.deepEqual(await u.remove("erik", { version: ve, role: "admin" }), { ok: true, version: ve });
  assert.equal(await u.account("erik"), null);
  assert.deepEqual(await u.remove("anna", { version: va, role: "admin" }), { ok: false, why: "last-admin" });
  assert.equal((await u.account("anna"))?.role, "admin");
});
