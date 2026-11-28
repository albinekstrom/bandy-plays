import { test, before } from "node:test";
import assert from "node:assert/strict";

const SECRET = "test-secret-test-secret-test-secret-123";
process.env.AUTH_SECRET = SECRET;
let makeToken: typeof import("../src/lib/session").makeToken;
let checkToken: typeof import("../src/lib/session").checkToken;
let MAX_AGE: number;
let same: typeof import("../src/lib/session").same;
before(async () => {
  ({ makeToken, checkToken, MAX_AGE, same } = await import("../src/lib/session"));
});

test("token round-trips to the name", async () => {
  assert.equal((await checkToken(await makeToken("daniel", 0)))?.name ?? null, "daniel");
});

test("missing or malformed tokens are rejected", async () => {
  for (const t of [undefined, "", "a", "a.b", "a.b.c.d", "..", "daniel.9999999999."]) {
    assert.equal(await checkToken(t), null, String(t));
  }
});

test("a tampered name, expiry or signature is rejected", async () => {
  const [name, exp, sig] = (await makeToken("anna", 0)).split(".");
  assert.equal((await checkToken(`daniel.${exp}.${sig}`))?.name ?? null, null);
  assert.equal((await checkToken(`${name}.${Number(exp) + 1000}.${sig}`))?.name ?? null, null);
  assert.equal((await checkToken(`${name}.${exp}.${sig.replace(/.$/, c => (c === "0" ? "1" : "0"))}`))?.name ?? null, null);
  assert.equal((await checkToken(`${name}.${exp}.${"0".repeat(sig.length)}`))?.name ?? null, null);
});

test("an expired token is rejected, even with a valid signature", async () => {
  const real = Date.now;
  try {
    Date.now = () => real() - (MAX_AGE + 60) * 1000; // issued in the past
    const old = await makeToken("anna", 0);
    Date.now = real;
    assert.equal((await checkToken(old))?.name ?? null, null);
  } finally { Date.now = real; }
});

test("a token signed with another secret is rejected", async () => {
  const t = await makeToken("anna", 0);
  process.env.AUTH_SECRET = "another-secret-another-secret-another-1";
  try { assert.equal((await checkToken(t))?.name ?? null, null); }
  finally { process.env.AUTH_SECRET = SECRET; }
});

test("a short AUTH_SECRET is refused", async () => {
  process.env.AUTH_SECRET = "short";
  try { await assert.rejects(makeToken("anna", 0)); }
  finally { process.env.AUTH_SECRET = SECRET; }
});

test("same compares strings exactly", () => {
  assert.ok(same("abc", "abc"));
  assert.ok(!same("abc", "abd"));
  assert.ok(!same("abc", "ab"));
});
