/* Offline copies (lib/offline/copies.ts): whose they are, what a refresh changes, what the
   offline page shows. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { accountOf, copyKey, copyOf, foreign, lastSaved, mayPresent, refreshPlan, staleOf, viewOf } from "../src/lib/offline/copies";
import type { Play } from "../src/lib/types";

const play = (id: string, updatedAt = "2026-12-01T10:00:00.000Z"): Play =>
  ({ id, name: id, updatedAt, pieces: [], steps: [], shareToken: "secret-token" } as unknown as Play);

test("copies are kept per user within his team", () => {
  const a = accountOf({ name: "daniel", team: "t1" });
  assert.notEqual(a, accountOf({ name: "daniel", team: "t2" }));
  assert.notEqual(a, accountOf({ name: "laget", team: "t1" }));
  assert.notEqual(copyKey(a, "p1"), copyKey(accountOf({ name: "daniel", team: "t2" }), "p1"));
});

test("cleanup: every other account's copies go; signed out (null), all of them", () => {
  const rows = [
    { key: "t1/daniel#p1", account: "t1/daniel" },
    { key: "t1/daniel#p2", account: "t1/daniel" },
    { key: "t1/laget#p1", account: "t1/laget" },
    { key: "t2/daniel#p1", account: "t2/daniel" },
  ];
  assert.deepEqual(foreign(rows, "t1/daniel"), ["t1/laget#p1", "t2/daniel#p1"]);
  assert.deepEqual(foreign(rows, null), rows.map(r => r.key));
  assert.deepEqual(foreign(rows, "t3/nobody"), rows.map(r => r.key));
  // holders are keyed by their account
  assert.deepEqual(foreign([{ account: "t1/daniel" }, { account: "t1/laget" }], "t1/daniel"), ["t1/laget"]);
});

test("a copy never keeps the share link and says when it was saved and what the plan gave", () => {
  const now = new Date("2026-12-04T15:00:00.000Z");
  const c = copyOf("t1/daniel", play("p1"), true, now);
  assert.equal(c.key, "t1/daniel#p1");
  assert.equal(c.play.shareToken, null);
  assert.equal(c.savedAt, now.toISOString());
  assert.equal(c.premium, true);
  assert.equal(copyOf("t1/daniel", play("p1"), false).premium, false);
});

test("a refresh replaces the kept copies, drops what the account no longer sees, adds new plays only with 'all'", () => {
  assert.deepEqual(refreshPlan(["a", "b", "c"], ["a", "c", "d"], false), { put: ["a", "c"], drop: ["b"] });
  assert.deepEqual(refreshPlan(["a", "b"], ["a", "c", "d"], true), { put: ["a", "c", "d"], drop: ["b"] });
  assert.deepEqual(refreshPlan([], ["a"], false), { put: [], drop: [] });
  assert.deepEqual(refreshPlan(["a"], [], false), { put: [], drop: ["a"] });
});

test("with the start page's list only changed (and, with 'all', new) plays are downloaded", () => {
  const saved = [{ id: "a", updatedAt: "1" }, { id: "b", updatedAt: "1" }, { id: "gone", updatedAt: "1" }];
  const list = [{ id: "a", updatedAt: "1" }, { id: "b", updatedAt: "2" }, { id: "new", updatedAt: "1" }];
  assert.deepEqual(staleOf(saved, list, false), { fetch: ["b"], drop: ["gone"] });
  assert.deepEqual(staleOf(saved, list, true), { fetch: ["b", "new"], drop: ["gone"] });
  assert.deepEqual(staleOf([], list, true), { fetch: ["a", "b", "new"], drop: [] });
  assert.deepEqual(staleOf([], list, false), { fetch: [], drop: [] });
});

test("the offline page stands in for the address asked for", () => {
  assert.deepEqual(viewOf("/spel/abc-1"), { kind: "play", id: "abc-1", present: false });
  assert.deepEqual(viewOf("/spel/abc-1/"), { kind: "play", id: "abc-1", present: false });
  assert.deepEqual(viewOf("/presentera/abc-1"), { kind: "play", id: "abc-1", present: true });
  for (const p of ["/", "/offline", "/konton", "/spel", "/spel/a/b", "/spel/%E0%A4%A"]) assert.deepEqual(viewOf(p), { kind: "list" }, p);
});

test("offline presentation: a coach, and only with Premium as the copy was saved", () => {
  assert.ok(mayPresent("admin", { premium: true }));
  assert.ok(!mayPresent("admin", { premium: false }));
  assert.ok(!mayPresent("team", { premium: true }));
  assert.ok(!mayPresent("player", { premium: true }));
});

test("the newest copy's time", () => {
  assert.equal(lastSaved([]), null);
  assert.equal(lastSaved([{ savedAt: "2026-12-01T10:00:00.000Z" }, { savedAt: "2026-12-03T10:00:00.000Z" }, { savedAt: "2026-12-02T10:00:00.000Z" }]), "2026-12-03T10:00:00.000Z");
});
