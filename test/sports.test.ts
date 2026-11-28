import { test } from "node:test";
import assert from "node:assert/strict";
import { SCHEMA_VERSION, upgrade, parsePlayData } from "../src/lib/schema";
import { newPlayData } from "../src/lib/play";
import { bandy, knownSport, sportOf, zoneOf } from "../src/lib/sports";
import type { PlayData } from "../src/lib/types";

const base = () => {
  const d = newPlayData();
  return { pieces: d.pieces, steps: d.steps };
};

test("a play for a sport this version doesn't know parses, upgrades and round-trips unchanged", () => {
  const play = { ...base(), v: SCHEMA_VERSION, sport: "future-sport", zone: 30, rinkLights: { on: true }, extra: [1, 2] };
  const before = structuredClone(play);
  const parsed = parsePlayData(play);
  assert.ok(parsed);
  assert.deepEqual(parsed, before);
  const up = upgrade(parsed);
  assert.deepEqual(up, before);
  assert.deepEqual(parsePlayData(JSON.parse(JSON.stringify(up))), before);
  // drawn as bandy here, with bandy's default zone, but the stored values stay
  assert.equal(sportOf(up), bandy);
  assert.equal(zoneOf(up, bandy), bandy.zone!.default);
});

test("known sports keep their limits; no sport means bandy", () => {
  assert.equal(parsePlayData({ ...base(), zone: 30 }), null);
  assert.equal(parsePlayData({ ...base(), sport: "bandy", zone: 30 }), null);
  assert.ok(parsePlayData({ ...base(), sport: "bandy", zone: 7.5 }));
  assert.equal(parsePlayData({ ...base(), sport: "bandy", zone: "7" }), null);
  assert.equal(parsePlayData({ ...base(), sport: 7 }), null);
  assert.equal(parsePlayData({ ...base(), sport: "" }), null);
});

test("old plays upgrade without a sport and read as bandy", () => {
  const old: PlayData & { v: number } = { ...base(), v: 2, zone: 6 };
  const up = upgrade(old);
  assert.equal(up.v, SCHEMA_VERSION);
  assert.equal("sport" in up, false);
  assert.equal(sportOf(up), bandy);
  assert.equal(newPlayData().sport, "bandy");
});

test("knownSport: no sport or a registered one is known; anything else opens read-only", () => {
  assert.ok(knownSport({}));
  assert.ok(knownSport({ sport: "bandy" }));
  assert.ok(!knownSport({ sport: "future" }));
  assert.ok(!knownSport({ sport: "toString" }));
  assert.ok(!knownSport({ sport: 3 as never }));
});
