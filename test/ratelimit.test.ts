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

test("lockLeft: free under the limit, then backs off and caps at the policy's longest lock", () => {
  const now = 1_000_000;
  assert.equal(rl.lockLeft({ fails: 4, last: now }, 5, now), 0);
  assert.equal(rl.lockLeft({ fails: 5, last: now }, 5, now), 60);
  assert.equal(rl.lockLeft({ fails: 6, last: now }, 5, now), 120);
  assert.equal(rl.lockLeft({ fails: 20, last: now }, 5, now), 900); // SHORT: 15 min
  assert.equal(rl.lockLeft({ fails: 20, last: now }, 5, now, rl.STRICT), rl.STRICT.maxLock);
  assert.equal(rl.lockLeft({ fails: 5000, last: now }, 5, now, rl.STRICT), rl.STRICT.maxLock); // no overflow
  assert.equal(rl.lockLeft({ fails: 5, last: now - 61 }, 5, now), 0);
  // SHORT forgets after 15 min, STRICT keeps the count (and the long lock) for a day
  assert.equal(rl.lockLeft({ fails: 30, last: now - 16 * 60 }, 5, now), 0);
  assert.ok(rl.lockLeft({ fails: 30, last: now - 16 * 60 }, 5, now, rl.STRICT) > 0);
});

test("STRICT: the window outlasts the longest lock, so a patient guesser never starts over", () => {
  assert.ok(rl.STRICT.window > rl.STRICT.maxLock);
  // a guesser who tries again the second each lock ends, for a week
  const limit = rl.LIMITS.name;
  let r: { fails: number; last: number } | null = null, t = 0, tries = 0;
  const perDay: number[] = [];
  const DAY = 24 * 3600;
  for (let day = 0; day < 7; day++) {
    const start = tries;
    while (t < (day + 1) * DAY) {
      const wait = rl.lockLeft(r, limit, t, rl.STRICT);
      if (wait) { t += wait; continue; }
      r = r && t - r.last <= rl.STRICT.window ? { fails: r.fails + 1, last: t } : { fails: 1, last: t };
      tries++;
      t += 1;
    }
    perDay.push(tries - start);
  }
  assert.ok(perDay[0] <= limit + 15, `day 1: ${perDay[0]}`);
  for (const n of perDay.slice(1)) assert.ok(n <= 7, `later days: ${perDay}`);
});

test("account guards: a stranger failing on purpose can't lock the owner out from his own IP", async () => {
  const stranger = rl.accountGuards("login", "daniel", "ip-stranger");
  for (let i = 0; i < 30; i++) await wrongTry(stranger.guards);
  assert.ok((await rl.gate(stranger.guards)).wait > 0); // the stranger is locked
  const owner = rl.accountGuards("login", "daniel", "ip-owner");
  const g = await rl.gate(owner.guards);
  assert.equal(g.wait, 0); // the owner still gets to try his password
  await g.passed(owner.forget);
});

test("account guards: many IPs together hit the per-name ceiling", async () => {
  let allowed = 0;
  for (let i = 0; i < rl.LIMITS.nameAll + 50; i++) {
    // each IP only tries a couple of times: under its own limits
    if (await wrongTry(rl.accountGuards("login", "olof", "ip" + Math.floor(i / 2)).guards)) allowed++;
  }
  assert.equal(allowed, rl.LIMITS.nameAll);
  // the ceiling also refuses the owner (any IP), but only briefly: a short lock, not STRICT's 4 h
  const wait = (await rl.gate(rl.accountGuards("login", "olof", "ip-owner").guards)).wait;
  assert.ok(wait > 0 && wait <= 60, `wait ${wait}`);
});

test("per-name ceiling: high limit, locks at most 15 min however long it is hammered", () => {
  const now = 1_000_000;
  assert.equal(rl.LIMITS.nameAll, 300);
  assert.equal(rl.CEILING.maxLock, 15 * 60);
  assert.equal(rl.lockLeft({ fails: 5000, last: now }, rl.LIMITS.nameAll, now, rl.CEILING), 15 * 60);
  // the count is still kept a day: after the lock, one try and it locks again
  assert.ok(rl.lockLeft({ fails: 400, last: now - 16 * 60 }, rl.LIMITS.nameAll, now, rl.CEILING) === 0);
  assert.ok(rl.CEILING.window >= rl.STRICT.window);
  // the per name+IP pair keeps the escalating STRICT lock
  const pair = rl.accountGuards("login", "x", "ip").guards.find(g => g.key.includes(":pair:"))!;
  assert.equal(pair.maxLock, rl.STRICT.maxLock);
});

test("owner guards (codes, current password): the name is locked strictly", async () => {
  const { guards } = rl.ownerGuards("totp", "kalle", "ip-k");
  for (let i = 0; i < rl.LIMITS.name; i++) assert.ok(await wrongTry(guards));
  const wait = (await rl.gate(guards)).wait;
  assert.ok(wait > 0 && wait <= 60);
  // from another IP the same name is still locked: only the password holder gets here
  assert.ok((await rl.gate(rl.ownerGuards("totp", "kalle", "ip-other").guards)).wait > 0);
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
