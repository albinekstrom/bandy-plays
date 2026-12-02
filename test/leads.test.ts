import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let lib: typeof import("../src/lib/leads");
before(async () => {
  delete process.env.DATABASE_URL;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-leads-")));
  lib = await import("../src/lib/leads");
});

const good = { name: " Eva  Berg ", club: "IFK Test", team: "P14", email: "eva@example.se", phone: "", message: "" };

test("validateLead trims, normalises and nulls empty optionals", () => {
  const v = lib.validateLead(good, "en");
  assert.ok(v.ok);
  if (v.ok) assert.deepEqual(v.lead, { name: "Eva Berg", club: "IFK Test", team: "P14", email: "eva@example.se", phone: null, message: null, locale: "en" });
});

test("validateLead names the first bad field", () => {
  const f = (o: Record<string, string>) => { const v = lib.validateLead({ ...good, ...o }, "sv"); return v.ok ? null : v.field; };
  assert.equal(f({ name: " " }), "name");
  assert.equal(f({ club: "" }), "club");
  assert.equal(f({ team: "x".repeat(41) }), "team");
  assert.equal(f({ email: "not-an-email" }), "email");
  assert.equal(f({ email: "a@b" }), "email");
  assert.equal(f({ phone: "abc" }), "phone");
  assert.equal(f({ phone: "+46 70 123 45 67" }), null);
  assert.equal(f({ message: "x".repeat(1001) }), "message");
});

test("file store: add, list newest first, markHandled", async () => {
  const s = lib.leads();
  const a = await s.add({ ...(lib.validateLead(good, "sv") as { ok: true; lead: import("../src/lib/leads").LeadInput }).lead });
  await new Promise(r => setTimeout(r, 5));
  const b = await s.add({ ...(lib.validateLead({ ...good, name: "Olle" }, "sv") as { ok: true; lead: import("../src/lib/leads").LeadInput }).lead });
  const list = await s.list();
  assert.deepEqual(list.map(l => l.id), [b.id, a.id]);
  assert.equal(list[0].handledAt, null);
  await s.markHandled(a.id);
  const after = await s.list();
  assert.ok(after.find(l => l.id === a.id)!.handledAt);
  assert.equal(after.find(l => l.id === b.id)!.handledAt, null);
});
