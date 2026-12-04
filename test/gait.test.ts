import { test } from "node:test";
import assert from "node:assert/strict";
import { GAIT, type Foot, footAt, gaitFoot, gaitMode, measure, newGait, stepGait, turnLean } from "../src/lib/gait";
/** Drive the gait with a constant speed and curvature for `s` seconds. */
function run(v: number, k: number, s = 1, g = newGait()) {
  for (let i = 0; i < s * 60; i++) stepGait(g, v, k, 1 / 60);
  return g;
}

test("gait: slow is a ready stance, a straight is strides, a turn is crossovers each way", () => {
  assert.equal(run(0.3, 0).mode, "ready");
  assert.equal(run(5, 0).mode, "stride");
  assert.equal(run(5, 1 / 8).mode, "crossR");
  assert.equal(run(5, -1 / 8).mode, "crossL");
  assert.equal(run(1.5, 1 / 8).mode, "stride", "too slow to cross");
  // an S-curve: right, straight, left; the weights always sum to 1
  const g = run(5, 1 / 8);
  for (const k of [1 / 8, 0, -1 / 8]) {
    run(5, k, 1, g);
    assert.ok(Math.abs(Object.values(g.w).reduce((a, b) => a + b) - 1) < 1e-9);
  }
  assert.equal(g.mode, "crossL");
});

test("gait: hysteresis on speed and curvature", () => {
  assert.equal(gaitMode("ready", 1.1, 0), "ready");
  assert.equal(gaitMode("stride", 1.1, 0), "stride");
  assert.equal(gaitMode("stride", 5, (GAIT.crossIn + GAIT.crossOut) / 2), "stride");
  assert.equal(gaitMode("crossR", 5, (GAIT.crossIn + GAIT.crossOut) / 2), "crossR");
  assert.equal(gaitMode("crossR", 5, GAIT.crossOut * 0.9), "stride");
});

test("gait: a change blends over ~0.2 s, never in one frame", () => {
  const g = run(5, 0);
  stepGait(g, 5, 1 / 6, 1 / 60);
  stepGait(g, 5, 1 / 6, 1 / 60);
  const g2 = run(5, 1 / 6, 0.15, g);
  assert.equal(g2.mode, "crossR");
  assert.ok(g2.w.crossR > 0 && g2.w.crossR < 1, "still blending");
  assert.equal(run(5, 1 / 6, 0.5, g2).w.crossR, 1);
});

test("gait: the lean grows with speed² · curvature, into the turn", () => {
  assert.ok(turnLean(6, 1 / 10) > turnLean(3, 1 / 10));
  assert.ok(turnLean(6, -1 / 10) < 0);
  assert.ok(Math.abs(turnLean(20, 1)) <= GAIT.leanMax);
  assert.ok(run(6, 1 / 10).lean > 0.2);
});

test("gait: feet stay on or above the ice, one always on it, and never pass through each other", () => {
  const l: Foot = { x: 0, lift: 0, z: 0, yaw: 0 }, r: Foot = { ...l };
  for (const mode of ["ready", "stride", "crossL", "crossR"] as const) {
    for (let i = 0; i < 720; i++) {
      const ph = (i / 720) * 4 * Math.PI;
      gaitFoot(mode, -1, ph, l);
      gaitFoot(mode, 1, ph, r);
      assert.ok(l.lift >= 0 && r.lift >= 0);
      assert.ok(l.lift === 0 || r.lift === 0, `${mode}: both feet off the ice at ${ph.toFixed(2)}`);
      // the boots are ~0.1 m wide: side by side they keep apart; where they cross, one is well
      // in front of the other and lifted over
      const side = Math.abs(l.z - r.z), ahead = Math.abs(l.x - r.x), lifted = Math.max(l.lift, r.lift);
      assert.ok(side > 0.1 || (ahead > 0.25 && lifted > 0.04), `${mode}: feet meet at ${ph.toFixed(2)} (side ${side.toFixed(2)}, ahead ${ahead.toFixed(2)})`);
      if (mode === "crossR" || mode === "crossL") {
        // the crossing (outside) foot passes in front
        const c = mode === "crossR" ? 1 : -1, out = c > 0 ? l : r, inn = c > 0 ? r : l;
        if (c * (out.z - inn.z) > 0) assert.ok(out.x > inn.x, "crossed in front");
      }
    }
  }
  // the blended pose shifts the feet out of the lean
  const g = run(6, 1 / 10);
  const a = footAt(g, 1, 0, { ...l }), b = gaitFoot("crossR", 1, 0, { ...l });
  assert.ok(a.z < b.z);
});

test("gait: speed and curvature measured from positions", () => {
  const m = { heading: NaN, v: 0, k: 0 };
  // round a circle of radius 10 at 5 m/s
  let a = 0;
  const R = 10, dt = 1 / 60, w = 5 / R;
  for (let i = 0; i < 10; i++) {
    const b = a + w * dt;
    measure(R * Math.sin(a), R - R * Math.cos(a), R * Math.sin(b), R - R * Math.cos(b), dt, m);
    a = b;
  }
  assert.ok(Math.abs(m.v - 5) < 0.01);
  assert.ok(Math.abs(m.k - 1 / R) < 0.002, `k ${m.k}`);
});
