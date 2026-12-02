import { test, before } from "node:test";
import assert from "node:assert/strict";

process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
let remote: typeof import("../src/lib/remote");
let auth: typeof import("../src/lib/auth");
let body: typeof import("../src/lib/body");
before(async () => {
  delete process.env.DATABASE_URL;
  remote = await import("../src/lib/remote");
  auth = await import("../src/lib/auth");
  body = await import("../src/lib/body");
});

test("F1: only trainers may use the phone remote", () => {
  assert.equal(remote.mayUseRemote({ role: "admin" }), true);
  assert.equal(remote.mayUseRemote({ role: "team" }), false);
  assert.equal(remote.mayUseRemote({ role: "player" }), false);
  assert.equal(remote.mayUseRemote(null), false);
});

test("F1: the remote pass is per account and code, signed, and keeps the newest few", () => {
  let c = remote.passWith(undefined, "daniel", "1234");
  assert.ok(remote.passHas(c, "daniel", "1234"));
  assert.ok(!remote.passHas(c, "anna", "1234")); // another account
  assert.ok(!remote.passHas(c, "daniel", "1235")); // another code
  assert.ok(!remote.passHas(c.replace(/.$/, ch => (ch === "0" ? "1" : "0")), "daniel", "1234")); // tampered
  assert.ok(!remote.passHas("1234." + "0".repeat(64), "daniel", "1234"));
  for (const code of ["1111", "2222", "3333", "4444"]) c = remote.passWith(c, "daniel", code);
  assert.equal(c.split(",").length, remote.PASS_MAX);
  assert.ok(remote.passHas(c, "daniel", "4444"));
  assert.ok(!remote.passHas(c, "daniel", "1234")); // the oldest is dropped
  // junk in the cookie is dropped, a code already there is not duplicated
  const again = remote.passWith("junk," + c, "daniel", "4444");
  assert.equal(again.split(",").length, remote.PASS_MAX);
  assert.ok(!again.includes("junk"));
});

test("F4: the share link reaches admins only", () => {
  const play = { id: "p", shareToken: "secret-token" };
  assert.equal(auth.forViewer(play, { role: "admin" }).shareToken, "secret-token");
  assert.equal(auth.forViewer(play, { role: "team" }).shareToken, null);
  assert.equal(auth.forViewer(play, { role: "player" }).shareToken, null);
  assert.equal(play.shareToken, "secret-token"); // the original is not changed
});

const put = (text: string, headers: Record<string, string> = {}) =>
  new Request("http://x/api/plays/p", { method: "PUT", body: text, headers });

test("F9: a save body over the cap is refused before it is parsed", async () => {
  const max = body.MAX_PLAY_BYTES;
  assert.ok(max >= 512 * 1024 && max < 4.5 * 1024 * 1024);
  const ok = JSON.stringify({ name: "x", pad: "a".repeat(1000) });
  assert.equal(await body.readCapped(put(ok), max), ok);
  assert.equal(await body.readCapped(put("å".repeat(10)), 20), "å".repeat(10)); // 20 bytes: at the cap
  assert.equal(await body.readCapped(put("å".repeat(11)), 20), null); // 22 bytes
  assert.equal(await body.readCapped(put("a".repeat(max + 1)), max), null);
  // a declared length over the cap is refused without reading
  assert.equal(await body.readCapped(put("{}", { "content-length": String(max + 1) }), max), null);
});

test("F9: a realistic large play fits well under the cap", async () => {
  const { newPlayData } = await import("../src/lib/play");
  const { DEFAULT_SPORT } = await import("../src/lib/sports");
  const { parsePlayData } = await import("../src/lib/schema");
  const d = newPlayData(DEFAULT_SPORT);
  const first = d.steps[0];
  // 60 steps + 3 variants of 15: all 11 players run every step (8 points each; real plays
  // average 3 points an arrow) and every step has a text. About 3x the density measured in use.
  const arrows = d.pieces.filter(p => p.side === "us").map((p, i) => ({
    id: "a" + i, kind: "run" as const, piece: p.id, pts: Array.from({ length: 8 }, (_, k) => [10.123 + k, 20.456 + k] as [number, number]),
  }));
  const step = (i: number) => ({ ...first, id: "s" + i, text: "Steg ".repeat(40), arrows });
  const steps = Array.from({ length: 60 }, (_, i) => step(i));
  const play = { name: "Stor", ...d, steps, variants: [1, 2, 3].map(v => ({ id: "v" + v, name: "Variant " + v, from: 10, steps: steps.slice(0, 15) })) };
  assert.ok(parsePlayData(play));
  const size = Buffer.byteLength(JSON.stringify(play));
  assert.ok(size < body.MAX_PLAY_BYTES / 2, `${size} bytes`);
});

test("F9: jsonObject takes objects only", () => {
  assert.deepEqual(body.jsonObject('{"a":1}'), { a: 1 });
  for (const t of ["[]", "1", "null", '"x"', "{", ""]) assert.equal(body.jsonObject(t), null, t);
});
