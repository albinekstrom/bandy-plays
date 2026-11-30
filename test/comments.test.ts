import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The file store keeps its data under process.cwd()/.data, so run in a scratch directory.
let lib: typeof import("../src/lib/comments");
before(async () => {
  delete process.env.DATABASE_URL;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-comments-")));
  lib = await import("../src/lib/comments");
});

const base = { step: null, line: null, author: "ERIK", account: "erik", body: "Hej" };

test("comments are listed per play, oldest first, and go with their play", async () => {
  const c = lib.comments();
  const a = await c.add({ ...base, playId: "p1", body: "först" });
  await c.add({ ...base, playId: "p2", body: "annat spel" });
  const b = await c.add({ ...base, playId: "p1", body: "sen", step: 2, line: "v1" });
  assert.deepEqual((await c.list("p1")).map(x => x.id), [a.id, b.id]);
  assert.equal((await c.get(b.id))?.step, 2);
  await c.remove(a.id);
  assert.deepEqual((await c.list("p1")).map(x => x.id), [b.id]);
  await c.removeForPlay("p1");
  assert.equal((await c.list("p1")).length, 0);
  assert.equal((await c.list("p2")).length, 1);
});

test("who may remove a comment", () => {
  const mine = { ...base, id: "x", playId: "p", createdAt: "" };
  assert.equal(lib.canRemove(mine, { name: "erik", role: "player" }), true);
  assert.equal(lib.canRemove(mine, { name: "anna", role: "player" }), false);
  assert.equal(lib.canRemove(mine, { name: "daniel", role: "admin" }), true);
  // the shared team account is everyone: it removes nothing, not even what it wrote
  assert.equal(lib.canRemove({ ...mine, account: "laget" }, { name: "laget", role: "team" }), false);
});

test("the browser never gets the account name", () => {
  const v = lib.view({ ...base, id: "x", playId: "p", createdAt: "2026-11-30T10:00:00.000Z" }, { name: "erik", role: "player" });
  assert.equal("account" in v, false);
  assert.equal(v.canRemove, true);
});
