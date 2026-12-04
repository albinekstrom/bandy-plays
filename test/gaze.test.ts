import { test } from "node:test";
import assert from "node:assert/strict";
import { GAZE, angleDiff, damp, gazeMode, newGaze, smoothHeading, stepGaze } from "../src/lib/gaze";

const DEG = Math.PI / 180;
/** Run the gaze for `s` seconds at 60 fps with the ball fixed. */
function settle(bearing: number, pitch = -0.2, s = 2, g = newGaze()) {
  for (let i = 0; i < s * 60; i++) stepGaze(g, bearing, pitch, 1 / 60);
  return g;
}

test("gaze: a ball ahead keeps the head roughly forward", () => {
  const g = settle(20 * DEG);
  assert.equal(g.mode, "ahead");
  assert.ok(Math.abs(g.yaw - 20 * DEG * GAZE.bias) < 1e-3);
});

test("gaze: a ball beside turns the head to it", () => {
  const g = settle(-60 * DEG, -0.3);
  assert.equal(g.mode, "turn");
  assert.ok(Math.abs(g.yaw + 60 * DEG) < 1e-3);
  assert.ok(Math.abs(g.pitch + 0.3) < 1e-3);
});

test("gaze: a ball behind is past the neck: he looks forward", () => {
  const g = settle(170 * DEG);
  assert.equal(g.mode, "behind");
  assert.equal(g.yaw, 0);
  assert.equal(g.pitch, GAZE.rest);
});

test("gaze: at the limit the head stops there and never past it", () => {
  const g = settle(84 * DEG);
  assert.equal(g.mode, "turn");
  assert.ok(Math.abs(g.yaw - GAZE.limit) < 1e-3);
  let max = 0;
  const h = newGaze();
  for (let i = 0; i < 240; i++) { stepGaze(h, (40 + i) * DEG, 0, 1 / 60); max = Math.max(max, Math.abs(h.yaw)); }
  assert.ok(max <= GAZE.limit + 1e-9);
  // pitch stays in a neck's range
  assert.ok(settle(10 * DEG, -1.4).pitch >= GAZE.down - 1e-9);
});

test("gaze: hysteresis: a ball sitting on a boundary does not flip the mode", () => {
  for (const edge of [GAZE.field, GAZE.limit]) {
    for (const start of ["ahead", "turn", "behind"] as const) {
      let mode = gazeMode(start, edge), flips = 0;
      for (let i = 0; i < 200; i++) {
        const next = gazeMode(mode, edge + Math.sin(i) * (GAZE.hysteresis * 0.9)); // jitter inside the band
        if (next !== mode) flips++;
        mode = next;
      }
      assert.equal(flips, 0, `edge ${edge / DEG}° from ${start}`);
    }
  }
  // past the band it does change
  assert.equal(gazeMode("ahead", GAZE.field + GAZE.hysteresis * 1.1), "turn");
  assert.equal(gazeMode("turn", GAZE.field - GAZE.hysteresis * 1.1), "ahead");
  assert.equal(gazeMode("turn", GAZE.limit + GAZE.hysteresis * 1.1), "behind");
  assert.equal(gazeMode("behind", GAZE.limit - GAZE.hysteresis * 1.1), "turn");
});

test("gaze: changes ease in about a quarter second, without a jump", () => {
  const g = newGaze();
  stepGaze(g, -60 * DEG, 0, 1 / 60);
  assert.ok(Math.abs(g.yaw) < 3 * DEG, "no snap on the first frame");
  for (let i = 0; i < 17; i++) stepGaze(g, -60 * DEG, 0, 1 / 60); // 0.3 s
  assert.ok(Math.abs(g.yaw + 60 * DEG) < 8 * DEG, `${g.yaw / DEG}`);
  // critical damping: no overshoot
  const [x] = Array.from({ length: 200 }).reduce<[number, number]>(([x, v]) => damp(x, v, 1, GAZE.smooth, 1 / 60), [0, 0]);
  assert.ok(x <= 1 + 1e-9);
});

test("heading: smoothed over a fraction of a second, wrapped, snapped on a jump", () => {
  let h = 0;
  for (let i = 0; i < 6; i++) h = smoothHeading(h, 1, 1 / 60); // 0.1 s
  assert.ok(h > 0.2 && h < 0.6);
  assert.ok(Math.abs(angleDiff(smoothHeading(3.1, -3.1, 1 / 60), 3.1)) < 0.1, "across ±π it takes the short way");
  assert.equal(smoothHeading(0.3, 2, 0), 2);
});
