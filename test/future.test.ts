import { test } from "node:test";
import assert from "node:assert/strict";
import { frameAt, SKATE } from "../src/lib/play";
import { frameAhead, holderAhead, holderAt, seek, timeline } from "../src/lib/future";
import type { Piece, Pos, Step } from "../src/lib/types";

const near = (a: number, b: number, eps = 0.05) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);
const at = (x: number, y: number, dir = 0): Pos => ({ x, y, dir });

/* A, B and an opponent O. Step 1: A skates 24 m straight ahead (4 s at SKATE), then passes
   to B. Step 2: B has the ball and skates 12 m. Step 3: everyone stands. */
const pieces: Piece[] = [
  { id: "A", side: "us", label: "A" },
  { id: "B", side: "us", label: "B" },
  { id: "O", side: "them", label: "" },
];
const s1: Step = {
  id: "1", text: "", pos: { A: at(20, 30), B: at(60, 20), O: at(70, 40, 180) }, ball: { holder: "A", x: 0, y: 0 },
  arrows: [
    { id: "ra", kind: "run", piece: "A", pts: [[20, 30], [44, 30]] },
    { id: "p", kind: "pass", piece: null, pts: [[45, 30], [60, 20]] },
  ],
};
const s2: Step = {
  id: "2", text: "", pos: { A: at(44, 30), B: at(60, 20), O: at(70, 40, 180) }, ball: { holder: "B", x: 0, y: 0 },
  arrows: [{ id: "rb", kind: "run", piece: "B", pts: [[60, 20], [72, 20]] }],
};
const s3: Step = { id: "3", text: "", pos: { A: at(44, 30), B: at(72, 20), O: at(70, 40, 180) }, ball: { holder: "B", x: 0, y: 0 }, arrows: [] };

test("a move per pair of steps; a last step without arrows adds none", () => {
  assert.equal(timeline([s1, s2, s3], pieces).length, 2);
  assert.equal(timeline([s1], pieces).length, 1); // drawn arrows, no next step yet: a move to where they end
  assert.equal(timeline([s3], pieces).length, 0);
});

test("now is the step itself", () => {
  const plans = timeline([s1, s2, s3], pieces);
  const f = frameAhead(plans, [s1, s2, s3], 0, 0, 0);
  for (const id of ["A", "B", "O"]) { near(f.pos[id].x, s1.pos[id].x); near(f.pos[id].y, s1.pos[id].y); }
});

test("players keep skating along their drawn runs; one without a run stands", () => {
  const steps = [s1, s2, s3];
  const plans = timeline(steps, pieces);
  const f = frameAhead(plans, steps, 0, 0, 2);
  assert.deepEqual(f.pos.A, frameAt(plans[0], 2).pos.A);
  assert.ok(f.pos.A.x > 25 && f.pos.A.x < 44, `A has skated part of his run (${f.pos.A.x})`);
  near(f.pos.A.y, 30);
  near(f.pos.O.x, 70); near(f.pos.O.y, 40);
  near(f.pos.B.x, 60);
});

test("looking ahead runs on into the next step's moves", () => {
  const steps = [s1, s2, s3];
  const plans = timeline(steps, pieces);
  const T0 = plans[0].T;
  const f = frameAhead(plans, steps, 0, T0 - 0.5, 1.5); // 1 s into step 2
  assert.deepEqual(seek(plans, 0, T0 + 1), { i: 1, s: 1 });
  assert.deepEqual(f.pos.B, frameAt(plans[1], 1).pos.B);
  assert.ok(f.pos.B.x > 60, "B has started his run in step 2");
});

test("past the end of the play everyone stands where it ends", () => {
  const steps = [s1, s2, s3];
  const plans = timeline(steps, pieces);
  const f = frameAhead(plans, steps, 1, 0, 60);
  near(f.pos.B.x, 72); near(f.pos.A.x, 44);
  const still = frameAhead([], [s3], 0, 0, 3);
  near(still.pos.B.x, 72);
});

test("the last step's drawn arrows are followed even before the next step exists", () => {
  const plans = timeline([s1], pieces);
  const f = frameAhead(plans, [s1], 0, 0, 24 / SKATE + 1);
  near(f.pos.A.x, 44, 0.1);
});

test("who has the ball: the passer, nobody while the pass flies, then the receiver", () => {
  const steps = [s1, s2, s3];
  const plans = timeline(steps, pieces);
  const pass = plans[0].pass!;
  assert.equal(holderAt(plans[0], 0), "A");
  assert.equal(holderAt(plans[0], pass.start + pass.flight / 2), null);
  assert.equal(holderAt(plans[0], pass.start + pass.flight + 0.01), "B");
  assert.equal(holderAhead(plans, steps, 0, 0, 60), "B");
});
