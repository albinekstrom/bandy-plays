import assert from "node:assert/strict";
import { test } from "node:test";
import { autoPlace } from "../src/lib/auto";
import { plan } from "../src/lib/play";
import { DEFAULT_SPORT } from "../src/lib/sports";
import type { Piece, Step } from "../src/lib/types";

const pieces: Piece[] = [
  { id: "carrier", side: "us", label: "MV" }, { id: "wing", side: "us", label: "HT" },
  { id: "receiver", side: "us", label: "L" }, { id: "near", side: "them", label: "" },
  { id: "cover", side: "them", label: "" },
];
const both = { us: true, them: true };

function start(): Step {
  return { id: "a", text: "", arrows: [], ball: { holder: "carrier", x: 20, y: 10 },
    pos: Object.fromEntries([[20, 10], [40, 58], [55, 50], [30, 11], [72, 37]]
      .map(([x, y], i) => [pieces[i].id, { x, y, dir: 0 }])) };
}

test("cross-rink switch leaves immediately and preserves the coach's width", () => {
  const a = start(), b = structuredClone(a);
  a.arrows.push({ id: "pass", kind: "pass", piece: null, pts: [[20, 10], [55, 50]] });
  b.ball.holder = "receiver";
  const [, placed] = autoPlace([a, b], pieces, both);
  assert.equal(plan(a, placed).pass!.start, plan(a, b).pass!.start);
  for (const p of pieces) {
    assert.equal(placed.pos[p.id].x, a.pos[p.id].x);
    assert.equal(placed.pos[p.id].y, a.pos[p.id].y);
  }
});

test("during a buildup the wing glides, the cover holds depth and reapplying is stable", () => {
  const a = start(), b = structuredClone(a);
  b.pos.carrier.x += 12;
  const steps = autoPlace([a, b], pieces, both);
  const q = steps[1].pos;
  assert.deepEqual(q.carrier, b.pos.carrier);
  assert.ok(q.wing.x > a.pos.wing.x && q.wing.x <= a.pos.wing.x + 4.8);
  assert.equal(q.wing.y, a.pos.wing.y);
  assert.ok(q.cover.x >= a.pos.cover.x);
  assert.equal(plan(a, b).T, plan(a, steps[1]).T);
  assert.deepEqual(autoPlace(steps, pieces, both), steps);
  assert.deepEqual(autoPlace([a, b], pieces, { us: true, them: false })[1].pos.near, b.pos.near);
});

test("after a turnover only a nearby player on the defending side closes", () => {
  const a = start(), b = structuredClone(a), c = structuredClone(b);
  b.ball.holder = c.ball.holder = "near";
  b.pos.wing = { x: 32, y: 13, dir: 0 };
  a.pos.wing = { ...b.pos.wing };
  c.pos.near.x += 5;
  const placed = autoPlace([a, b, c], pieces, both);
  assert.ok(placed[2].pos.wing.x < placed[1].pos.wing.x);
  assert.deepEqual(placed[2].pos.near, c.pos.near);
});

test("after a pass the automatic players face where the ball lands, not the passer", () => {
  const a = start(), b = structuredClone(a);
  b.pos.carrier.x += 12; // the carrier skates, then passes across
  a.arrows.push({ id: "run", kind: "run", piece: "carrier", pts: [[20, 10], [32, 10]] });
  a.arrows.push({ id: "pass", kind: "pass", piece: null, pts: [[32, 10], [55, 50]] });
  b.ball = { holder: "receiver", x: 55, y: 50 };
  const q = autoPlace([a, b], pieces, both)[1].pos.cover;
  const ball = [55 + 1.2, 50]; // the receiver carries it just in front of him
  const want = Math.atan2(ball[1] - q.y, ball[0] - q.x) * 180 / Math.PI;
  assert.ok(Math.abs(q.dir - want) < 5, `${q.dir} vs ${want}`);
});

test("fields of the destination step's position are kept", () => {
  const a = start(), b = structuredClone(a);
  b.pos.carrier.x += 12;
  (a.pos.wing as unknown as Record<string, unknown>).only1 = 1;
  (b.pos.wing as unknown as Record<string, unknown>).only2 = 2;
  const q = autoPlace([a, b], pieces, both)[1].pos.wing as unknown as Record<string, unknown>;
  assert.equal(q.only1, undefined);
  assert.equal(q.only2, 2);
});

test("placement stays inside the play's own rink", () => {
  const small = { ...DEFAULT_SPORT, length: 40, width: 20 };
  const a = start(), b = structuredClone(a);
  for (const s of [a, b]) for (const q of Object.values(s.pos)) { q.x = Math.min(q.x, 38); q.y = Math.min(q.y, 18); }
  b.pos.carrier.x += 15;
  const placed = autoPlace([a, b], pieces, both, small)[1];
  for (const q of Object.values(placed.pos)) assert.ok(q.x <= 40 && q.y <= 20, `${q.x},${q.y}`);
});
