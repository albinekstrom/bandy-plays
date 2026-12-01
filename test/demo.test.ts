import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPlays, loadPlays, newDemoPlay, seedPlay, DEMO_MAX } from "../src/lib/demo";
import { dataOf, parsePlayData } from "../src/lib/schema";
import { frameAt, plan, selfPasses } from "../src/lib/play";
import { sv } from "../src/lib/i18n/sv";
import { en } from "../src/lib/i18n/en";

const seed = () => seedPlay(sv.demo.seed.name, sv.demo.seed.steps);

test("the demo seed play parses and has one text per step", () => {
  const p = seed();
  assert.ok(parsePlayData(JSON.parse(JSON.stringify(dataOf({ ...p })))));
  assert.equal(p.steps.length, sv.demo.seed.steps.length);
  assert.equal(en.demo.seed.steps.length, sv.demo.seed.steps.length);
  assert.deepEqual(selfPasses(p.steps), []);
});

test("the demo seed play plays back without anyone teleporting", () => {
  const { steps } = seed();
  for (let k = 0; k < steps.length - 1; k++) {
    const pl = plan(steps[k], steps[k + 1]);
    for (let i = 0; i <= 10; i++) {
      const f = frameAt(pl, (pl.T * i) / 10);
      assert.ok(f.ball.every(Number.isFinite));
      assert.ok(Object.values(f.pos).every(q => Number.isFinite(q.x) && Number.isFinite(q.y)));
    }
    const end = frameAt(pl, pl.T);
    for (const [id, q] of Object.entries(steps[k + 1].pos)) {
      assert.ok(Math.hypot(end.pos[id].x - q.x, end.pos[id].y - q.y) < 0.01, `step ${k + 1}: ${id} jumps`);
    }
    // a pass reaches the receiver: he has the ball in the next step
    const pass = steps[k].arrows.find(a => a.kind === "pass");
    if (pass) assert.notEqual(steps[k + 1].ball.holder, steps[k].ball.holder);
  }
});

test("stored demo plays: invalid ones are dropped, at most the limit, no storage means memory", () => {
  const good = seed();
  const plays = cleanPlays([good, { id: "x", name: "bad", steps: [] }, "junk", { ...good }]);
  assert.equal(plays.length, 1); // the duplicate id is dropped too
  assert.equal(cleanPlays(Array.from({ length: DEMO_MAX + 3 }, () => newDemoPlay("n"))).length, DEMO_MAX);
  // no localStorage under node: the plays live in memory, seeded once
  const a = loadPlays(seed), b = loadPlays(seed);
  assert.equal(a.length, 1);
  assert.equal(a[0].id, b[0].id);
});
