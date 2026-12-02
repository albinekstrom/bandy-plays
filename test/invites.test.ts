import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The file store keeps its data under process.cwd()/.data, so run in a scratch directory.
let lib: typeof import("../src/lib/invites");
before(async () => {
  delete process.env.DATABASE_URL;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-invites-")));
  lib = await import("../src/lib/invites");
});

test("an invite works once, and only its hash is stored", async () => {
  const inv = lib.invites();
  const made = await inv.create("daniel");
  assert.match(made.token, lib.INVITE_TOKEN_RE);
  assert.ok(await inv.valid(made.token));
  assert.ok(!JSON.stringify(await inv.pending()).includes(made.token));
  const id = await inv.use(made.token, "erik");
  assert.equal(id, made.id);
  assert.equal(await inv.use(made.token, "olle"), null);
  assert.ok(!(await inv.valid(made.token)));
  assert.ok(!(await inv.pending()).some(i => i.id === made.id));
});

test("a taken invite can be given back (name taken), and a withdrawn one is gone", async () => {
  const inv = lib.invites();
  const made = await inv.create("daniel");
  const id = (await inv.use(made.token, "erik"))!;
  await inv.release(id);
  assert.ok(await inv.valid(made.token));
  await inv.withdraw(made.id);
  assert.ok(!(await inv.valid(made.token)));
  assert.equal(await inv.use(made.token, "erik"), null);
  assert.equal(await inv.use("x".repeat(24), "erik"), null);
});
