import assert from "node:assert/strict";
import { test } from "node:test";
import { CLOSED, FREE, keepBall, KEEP_AHEAD, pressure } from "../src/lib/keep";
import { SKATE } from "../src/lib/play";
import { bandy } from "../src/lib/sports";
import type { Piece, Pos } from "../src/lib/types";

/* "Om han behåller bollen" (src/lib/keep.ts). */
const pieces: Piece[] = [
  { id: "vh", side: "us", label: "VH" }, { id: "mm", side: "us", label: "MM" },
  { id: "t1", side: "them", label: "" }, { id: "t2", side: "them", label: "" }, { id: "gk", side: "them", label: "" },
];
const at = (x: number, y: number, dir = 0): Pos => ({ x, y, dir });
const far = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test("he keeps skating the way he faces, 6 m a second, and the marks are at +1 s and +2 s", () => {
  const now = { vh: at(40, 10), mm: at(40, 30), t1: at(90, 60, 180), t2: at(95, 55, 180), gk: at(103.5, 32.5, 180) };
  const k = keepBall(pieces, now, "vh", bandy)!;
  assert.equal(k.holder, "vh");
  assert.deepEqual(k.points.map(p => p.ahead), [...KEEP_AHEAD]);
  assert.ok(Math.abs(k.points[0].at[0] - (40 + SKATE)) < 0.01 && Math.abs(k.points[0].at[1] - 10) < 0.01);
  assert.ok(Math.abs(k.points[1].at[0] - (40 + 2 * SKATE)) < 0.01);
  assert.deepEqual(k.path[0], [40, 10]);
  assert.ok(far(k.path[k.path.length - 1], k.points[1].at) < 0.01);
  // nobody near: free at both
  assert.deepEqual(k.points.map(p => p.state), ["free", "free"]);
  assert.ok(k.points[1].nearest > FREE);
});

test("the opponents close in: pressed after a second, closed after two, the nearest named", () => {
  const now = { vh: at(40, 10), mm: at(40, 30), t1: at(46, 18, 180), t2: at(58, 9, 180), gk: at(103.5, 32.5, 180) };
  const k = keepBall(pieces, now, "vh", bandy)!;
  const [one, two] = k.points;
  assert.ok(one.nearest < far([46, 18], [40, 10]), "nearer than now");
  assert.ok(two.nearest < one.nearest, "and nearer still");
  assert.equal(two.state, "closed");
  assert.ok(two.nearest >= 0.7, "never through him");
  assert.ok(two.by === "t1" || two.by === "t2");
  // both chase: the nearest from the inside (the middle of the rink), the one ahead into his way
  assert.deepEqual(one.chasers.map(c => c.id), ["t1", "t2"]);
  assert.ok(one.chasers[0].at[1] > one.at[1], "the presser is on the centre side");
  assert.ok(two.chasers[1].at[0] < 58, "the stopper stepped up");
  // an opponent moves at most 7 m a second, after a short reaction
  for (const p of k.points) for (const c of p.chasers) assert.ok(far(c.at, [now[c.id as "t1"].x, now[c.id as "t1"].y]) <= 7 * p.ahead + 1e-6);
  // the keeper stays in goal
  assert.ok(!one.chasers.some(c => c.id === "gk"));
});

test("during playback he carries on along his run: heading from his movement, turning as he turned", () => {
  const before = { vh: at(39, 10.6, -35), mm: at(40, 30), t1: at(90, 60), t2: at(95, 55), gk: at(103.5, 32.5) };
  const now = { ...before, vh: at(40, 10, -25) }; // moving towards -y, turning right (towards +y)
  const k = keepBall(pieces, now, "vh", bandy, before, 0.2)!;
  const straight = keepBall(pieces, { ...now, vh: at(40, 10, -31) }, "vh", bandy)!;
  assert.ok(k.points[1].at[1] > straight.points[1].at[1] + 1, "the turn carries on");
  // the turn is bounded: a jerk between two frames doesn't spin him round
  const jerk = keepBall(pieces, now, "vh", bandy, { ...before, vh: at(39, 10.6, 170) }, 0.2)!;
  assert.ok(jerk.points[1].at[0] > 40);
});

test("on a still step he sets off the way his run starts, not the way he happens to face", () => {
  const now = { vh: at(40, 10, 0), mm: at(40, 30), t1: at(90, 60), t2: at(95, 55), gk: at(103.5, 32.5) };
  const k = keepBall(pieces, now, "vh", bandy, null, 0, 90)!;
  assert.ok(Math.abs(k.points[0].at[0] - 40) < 0.01 && Math.abs(k.points[0].at[1] - 16) < 0.01);
});

test("the rink bounds him: at the boards he slides along them", () => {
  const now = { vh: at(100, 3, -30), mm: at(40, 30), t1: at(50, 60), t2: at(55, 55), gk: at(103.5, 32.5) };
  const k = keepBall(pieces, now, "vh", bandy)!;
  for (const [x, y] of k.path) assert.ok(x >= 1 && x <= bandy.length - 1 && y >= 1 && y <= bandy.width - 1);
  assert.equal(k.points[1].at[1], 1);
});

test("nothing without a ball holder; an opponent with the ball is chased by ours", () => {
  const now = { vh: at(40, 10), mm: at(40, 30), t1: at(60, 12, 180), t2: at(70, 30, 180), gk: at(103.5, 32.5, 180) };
  assert.equal(keepBall(pieces, now, null, bandy), null);
  assert.equal(keepBall(pieces, now, "nobody", bandy), null);
  const k = keepBall(pieces, now, "t1", bandy)!;
  assert.ok(k.points[1].at[0] < 60); // he faces our goal
  assert.ok(k.points[0].chasers.every(c => c.id === "vh" || c.id === "mm"));
});

test("pressure: free above 5 m, closed under 2 m", () => {
  assert.deepEqual([9, FREE, 3.8, CLOSED, 1.6].map(pressure), ["free", "pressed", "pressed", "pressed", "closed"]);
});
