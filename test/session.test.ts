import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const SECRET = "test-secret-test-secret-test-secret-123";
process.env.AUTH_SECRET = SECRET;
let makeToken: typeof import("../src/lib/session").makeToken;
let checkToken: typeof import("../src/lib/session").checkToken;
let MAX_AGE: number;
let same: typeof import("../src/lib/session").same;
before(async () => {
  ({ makeToken, checkToken, MAX_AGE, same } = await import("../src/lib/session"));
});

const sign = (body: string, secret = SECRET) => createHmac("sha256", secret).update(body).digest("hex");
const flip = (s: string) => s.replace(/.$/, c => (c === "0" ? "1" : "0"));

test("token round-trips to the name and version", async () => {
  assert.deepEqual(await checkToken(await makeToken("daniel", 0)), { name: "daniel", version: 0 });
  assert.deepEqual(await checkToken(await makeToken("anna", 7)), { name: "anna", version: 7 });
});

test("an old 3-part cookie (from before versions) counts as version 0", async () => {
  const exp = String(Math.floor(Date.now() / 1000) + 3600);
  const body = `anna.${exp}`;
  assert.deepEqual(await checkToken(`${body}.${sign(body)}`), { name: "anna", version: 0 });
  // tampered or expired old cookies are still rejected
  assert.equal(await checkToken(`daniel.${exp}.${sign(body)}`), null);
  assert.equal(await checkToken(`${body}.${flip(sign(body))}`), null);
  const oldBody = `anna.${Math.floor(Date.now() / 1000) - 10}`;
  assert.equal(await checkToken(`${oldBody}.${sign(oldBody)}`), null);
});

test("missing or malformed tokens are rejected", async () => {
  for (const t of [undefined, "", "a", "a.b", "a.b.c.d.e", "..", "...", "daniel.9999999999.", "daniel.x.0.sig", "daniel.9999999999.v.sig"]) {
    assert.equal(await checkToken(t), null, String(t));
  }
});

test("a tampered name, expiry, version or signature is rejected", async () => {
  const [name, exp, ver, sig] = (await makeToken("anna", 2)).split(".");
  assert.equal(await checkToken(`daniel.${exp}.${ver}.${sig}`), null);
  assert.equal(await checkToken(`${name}.${Number(exp) + 1000}.${ver}.${sig}`), null);
  assert.equal(await checkToken(`${name}.${exp}.3.${sig}`), null);
  assert.equal(await checkToken(`${name}.${exp}.${sig}`), null); // dropping the version
  assert.equal(await checkToken(`${name}.${exp}.${ver}.${flip(sig)}`), null);
  assert.equal(await checkToken(`${name}.${exp}.${ver}.${"0".repeat(sig.length)}`), null);
});

test("an expired token is rejected, even with a valid signature", async () => {
  const real = Date.now;
  try {
    Date.now = () => real() - (MAX_AGE + 60) * 1000; // issued in the past
    const old = await makeToken("anna", 1);
    Date.now = real;
    assert.equal(await checkToken(old), null);
  } finally { Date.now = real; }
});

test("a token signed with another secret is rejected", async () => {
  const t = await makeToken("anna", 0);
  process.env.AUTH_SECRET = "another-secret-another-secret-another-1";
  try { assert.equal(await checkToken(t), null); }
  finally { process.env.AUTH_SECRET = SECRET; }
});

test("a short AUTH_SECRET is refused", async () => {
  process.env.AUTH_SECRET = "short";
  try { await assert.rejects(makeToken("anna", 0)); }
  finally { process.env.AUTH_SECRET = SECRET; }
});

test("only an account name passes as a session's name (a pending 2FA cookie never does)", async () => {
  const exp = String(Math.floor(Date.now() / 1000) + 3600);
  // the pending cookie's MAC is over "2fa-pending:<name>.<exp>.<ver>" with the same secret:
  // moved into the name it must not pass as a session
  const body = "2fa-pending:daniel." + exp + ".3";
  assert.equal(await checkToken(body + "." + sign(body)), null);
  for (const name of ["Daniel", "d", "daniel1", "a".repeat(21), "da niel"]) {
    const b = name + "." + exp + ".0";
    assert.equal(await checkToken(b + "." + sign(b)), null, name);
  }
  const ok = "åsa." + exp + ".0";
  assert.deepEqual(await checkToken(ok + "." + sign(ok)), { name: "åsa", version: 0 });
});

test("same compares strings exactly", () => {
  assert.ok(same("abc", "abc"));
  assert.ok(!same("abc", "abd"));
  assert.ok(!same("abc", "ab"));
});
