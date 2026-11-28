import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The file store keeps its data under process.cwd()/.data, so run in a scratch directory.
let rl: typeof import("../src/lib/ratelimit");
before(async () => {
  delete process.env.DATABASE_URL;
  process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-rl-")));
  rl = await import("../src/lib/ratelimit");
});

/** One login-like attempt that always has the wrong password: true when it got to check it. */
async function wrongTry(guards: { key: string; limit: number }[]) {
  const g = await rl.gate(guards);
  return g.wait === 0;
}

test("50 parallel attempts on one name: at most `limit` get to check the password", async () => {
  const limit = rl.LIMITS.name;
  const results = await Promise.all(Array.from({ length: 50 }, () => wrongTry([{ key: "login:name:erik", limit }])));
  assert.equal(results.filter(Boolean).length, limit);
  // and it stays locked afterwards
  assert.equal((await rl.gate([{ key: "login:name:erik", limit }])).wait > 0, true);
});

test("name + IP: parallel attempts are bounded by the stricter key, refused ones do not count on the IP", async () => {
  const ip = { key: "login:ip:a", limit: rl.LIMITS.ip };
  const results = await Promise.all(Array.from({ length: 50 }, () => wrongTry([ip, { key: "login:name:olle", limit: rl.LIMITS.name }])));
  assert.equal(results.filter(Boolean).length, rl.LIMITS.name);
  // the IP only carries the attempts that were let through: another name still has room
  const other = await Promise.all(Array.from({ length: 50 }, (_, i) => wrongTry([ip, { key: "login:name:n" + i, limit: rl.LIMITS.name }])));
  assert.equal(other.filter(Boolean).length, rl.LIMITS.ip - rl.LIMITS.name);
});

test("a success forgets the name's failures but only takes its own attempt back from the IP", async () => {
  const ip = { key: "login:ip:b", limit: 3 }, name = { key: "login:name:anna", limit: 3 };
  assert.ok(await wrongTry([ip, name]));
  assert.ok(await wrongTry([ip, name]));
  const g = await rl.gate([ip, name]);
  assert.equal(g.wait, 0);
  await g.passed([name.key]);
  // name forgotten: 3 more tries for anna; the IP had 2 failures, so 1 more try from it
  assert.ok(await wrongTry([ip, name]));
  assert.ok(!(await wrongTry([ip, name])));
});

test("lockLeft: free under the limit, then backs off and caps at 15 min", () => {
  const now = 1_000_000;
  assert.equal(rl.lockLeft({ fails: 4, last: now }, 5, now), 0);
  assert.equal(rl.lockLeft({ fails: 5, last: now }, 5, now), 60);
  assert.equal(rl.lockLeft({ fails: 6, last: now }, 5, now), 120);
  assert.equal(rl.lockLeft({ fails: 20, last: now }, 5, now), 900);
  assert.equal(rl.lockLeft({ fails: 5, last: now - 61 }, 5, now), 0);
});

test("ipHash is keyed by AUTH_SECRET", () => {
  const a = rl.ipHash("192.0.2.1");
  assert.equal(a, rl.ipHash("192.0.2.1"));
  assert.notEqual(a, rl.ipHash("192.0.2.2"));
  const saved = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = "another-secret-another-secret-another-1";
  try { assert.notEqual(rl.ipHash("192.0.2.1"), a); }
  finally { process.env.AUTH_SECRET = saved; }
});
