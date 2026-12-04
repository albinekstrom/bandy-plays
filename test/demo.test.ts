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

/* ---------- premium in the demo: 30 days from the first visit ---------- */

test("demo premium: 30 days from the first visit in this browser, then none", async () => {
  const { demoDaysLeft, demoStart, DEMO_START_KEY, DEMO_PREMIUM_DAYS } = await import("../src/lib/demo");
  const DAY = 86_400_000;
  const t0 = Date.parse("2026-12-04T10:00:00Z");
  assert.equal(DEMO_PREMIUM_DAYS, 30);
  assert.equal(demoDaysLeft(t0, t0), 30);
  assert.equal(demoDaysLeft(t0, t0 + DAY - 1), 30); // the first 24 hours
  assert.equal(demoDaysLeft(t0, t0 + DAY), 29);
  assert.equal(demoDaysLeft(t0, t0 + 29 * DAY), 1); // the 30th day
  assert.equal(demoDaysLeft(t0, t0 + 30 * DAY), 0);
  assert.equal(demoDaysLeft(t0, t0 + 400 * DAY), 0);
  assert.equal(demoDaysLeft(t0, t0 - 5 * DAY), 30); // a clock set back: never more than 30
  // the first visit is stored once; a damaged or future value starts the count again
  const store = new Map<string, string>();
  const g = globalThis as unknown as { localStorage?: unknown };
  const had = g.localStorage;
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  try {
    assert.equal(demoStart(t0), t0);
    assert.equal(store.get(DEMO_START_KEY), "2026-12-04T10:00:00.000Z");
    assert.equal(demoStart(t0 + 10 * DAY), t0); // a later visit: the first one counts
    assert.equal(demoDaysLeft(demoStart(t0 + 10 * DAY), t0 + 10 * DAY), 20);
    store.set(DEMO_START_KEY, "rubbish");
    assert.equal(demoStart(t0 + DAY), t0 + DAY);
    store.set(DEMO_START_KEY, new Date(t0 + 100 * DAY).toISOString());
    assert.equal(demoStart(t0), t0);
    // storage blocked: every visit is the first
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    assert.equal(demoStart(t0 + 5 * DAY), t0 + 5 * DAY);
  } finally { g.localStorage = had; }
});
