import { test } from "node:test";
import assert from "node:assert/strict";
import { bandy, dashes, type Marking } from "../src/lib/sports";
import { RULES } from "../src/lib/sports/bandy";

/* The bandy markings against the rule numbers (SvBF "Spelregler för bandy" 2022/23 regel 1,
   FIB Bandy Playing Rules rule 1). */
const L = bandy.length, W = bandy.width, MIDY = W / 2;
const arcs = bandy.markings.filter((m): m is Extract<Marking, { kind: "arc" }> => m.kind === "arc");
const lines = bandy.markings.filter((m): m is Extract<Marking, { kind: "line" }> => m.kind === "line");
const dots = bandy.markings.filter((m): m is Extract<Marking, { kind: "dot" }> => m.kind === "dot");
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const goals = [[0, MIDY], [L, MIDY]] as const;

test("rule numbers", () => {
  assert.equal(RULES.penaltyArea, 17);
  assert.equal(RULES.penaltySpot, 12);
  assert.equal(RULES.centreCircle, 5);
  assert.equal(RULES.freeStroke, 17);
  assert.equal(RULES.freeStrokeCircle, 5);
  assert.equal(RULES.cornerLine, 5);
  assert.equal(RULES.corner, 1);
  assert.deepEqual([bandy.goal.width, bandy.goal.height], [3.5, 2.1]);
  assert.ok(bandy.length >= 90 && bandy.length <= 110 && bandy.width >= 45 && bandy.width <= 65);
});

test("centre line, centre circle and spot", () => {
  assert.ok(lines.some(m => near(m.from[0], L / 2) && near(m.to[0], L / 2) && near(Math.abs(m.to[1] - m.from[1]), W) && !m.dash));
  assert.ok(arcs.some(m => dist(m.at, [L / 2, MIDY]) < 1e-9 && m.r === 5 && m.from === undefined));
  assert.ok(dots.some(m => dist(m.at, [L / 2, MIDY]) < 1e-9));
});

test("penalty areas are 17 m semicircles from the middle of each goal line, and there is no goal-area arc", () => {
  for (const g of goals) {
    const at = arcs.filter(m => dist(m.at, g) < 1e-9);
    assert.equal(at.length, 1, "only the penalty arc is centred on the goal");
    assert.equal(at[0].r, 17);
    assert.ok(near(at[0].to! - at[0].from!, Math.PI));
  }
});

test("penalty spots 12 m out", () => {
  for (const x of [12, L - 12]) assert.ok(dots.some(m => dist(m.at, [x, MIDY]) < 1e-9));
});

test("free-stroke points: on the penalty line, 17 m from where it meets the end line, inside 5 m circles", () => {
  const circles = arcs.filter(m => m.r === 5 && m.from === undefined && dist(m.at, [L / 2, MIDY]) > 1);
  assert.equal(circles.length, 4);
  for (const c of circles) {
    const g = c.at[0] < L / 2 ? goals[0] : goals[1];
    assert.ok(near(dist(c.at, g), 17), "on the penalty line");
    const corner = [g[0], c.at[1] < MIDY ? MIDY - 17 : MIDY + 17];
    assert.ok(near(dist(c.at, corner), 17), "17 m from where the penalty line meets the end line");
    assert.ok(dots.some(d => dist(d.at, c.at) < 1e-9), "spot in the middle");
  }
  // 30° off the long axis: about 14.72 m out and 8.5 m to the side
  assert.ok(circles.some(c => near(c.at[0], 14.722, 1e-3) && near(c.at[1], MIDY - 8.5)));
});

test("dashed corner-stroke lines 5 m from each end line, side line to penalty line only", () => {
  const dashed = lines.filter(m => m.dash);
  assert.equal(dashed.length, 4);
  for (const m of dashed) {
    assert.ok(near(m.from[0], 5) || near(m.from[0], L - 5));
    assert.equal(m.from[0], m.to[0]);
    const g = m.from[0] < L / 2 ? goals[0] : goals[1];
    assert.ok(m.from[1] === 0 || m.from[1] === W, "starts at a side line");
    assert.ok(near(dist(m.to, g), 17), "ends on the penalty line");
    for (const [a, b] of dashes(m)) {
      assert.ok(dist(a, g) >= 17 - 1e-9 && dist(b, g) >= 17 - 1e-9, "never inside the penalty area");
      assert.ok(dist(a, b) > 0 && dist(a, b) <= m.dash![0] + 1e-9);
    }
  }
});

test("corner quarter circles, 1 m", () => {
  for (const c of [[0, 0], [L, 0], [0, W], [L, W]]) assert.ok(arcs.some(m => dist(m.at, c) < 1e-9 && m.r === 1 && near(m.to! - m.from!, Math.PI / 2)));
});

test("sarg along the long sides, ending 1–3 m from the corners, about 16 m red entrance", () => {
  const s = bandy.surface.sarg!;
  assert.ok(s.gap >= 1 && s.gap <= 3);
  assert.equal(s.entrance, 16);
});

test("dashes: an undashed line is one piece; a dashed one covers its length in on/off steps", () => {
  assert.deepEqual(dashes({ kind: "line", from: [0, 0], to: [3, 0] }), [[[0, 0], [3, 0]]]);
  assert.deepEqual(dashes({ kind: "line", from: [0, 0], to: [0, 5], dash: [1, 1] }), [[[0, 0], [0, 1]], [[0, 2], [0, 3]], [[0, 4], [0, 5]]]);
});

test("the start shapes stay on the ice", () => {
  for (const [, x, y] of bandy.start.us) assert.ok(x > 0 && x < L && y > 0 && y < W);
  for (const [x, y] of bandy.start.them) assert.ok(x > 0 && x < L && y > 0 && y < W);
});
