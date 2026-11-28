import assert from "node:assert/strict";
import { test } from "node:test";
import { autoPlace } from "../src/lib/auto";
import { plan } from "../src/lib/play";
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
