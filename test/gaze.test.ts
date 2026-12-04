import { test } from "node:test";
import assert from "node:assert/strict";
import { AIM, FRAME, GAZE, aimAt, angleDiff, ballCue, damp, gazeMode, newGaze, project, smoothHeading, stepGaze, type Eyes } from "../src/lib/gaze";
import { newPlayData, plan, frameAt, endState, carried } from "../src/lib/play";
import { dist } from "../src/lib/geom";
import type { Step } from "../src/lib/types";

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

/* ---------- the eyes camera: framing, the turn when behind, the marker ---------- */

const lensOf = (hfov: number, aspect: number, floor = -1): Eyes => {
  // as View3D: ~95° wide where the screen allows, never taller than 75°
  const v = Math.min(75 * DEG, 2 * Math.atan(Math.tan((hfov * DEG) / 2) / aspect));
  return { tanV: Math.tan(v / 2), aspect, floor };
};
const DESK = lensOf(95, 16 / 9), PHONE = lensOf(95, 390 / 844, -0.6);
const EYE = 1.55;
function settleEyes(bearing: number, elev: number, lens: Eyes, s = 2, g = newGaze()) {
  for (let i = 0; i < s * 60; i++) stepGaze(g, bearing, elev, 1 / 60, lens);
  return g;
}

test("eyes: the ball at his own stick sits low in the picture, not out of it nor in the middle", () => {
  const elev = Math.atan2(0.03 - EYE, 1.2); // the ball he carries
  for (const lens of [DESK, PHONE]) {
    const g = settleEyes(0, elev, lens);
    const { y, front } = project(0 - g.yaw, elev, g.pitch, lens.tanV, lens.aspect);
    const floor = lens.floor ?? -1, up = (y + 1) / 2; // share of the screen's height from its bottom
    assert.ok(front);
    assert.ok(up >= 0.12 && up <= 0.25 + 1e-9 && y > floor, `ball ${up} of the screen up from the bottom`);
    assert.ok(y < 0, "below the middle");
    // only as far down as it takes: the rest pitch would have lost it below the picture
    assert.ok(project(0, elev, GAZE.rest, lens.tanV, lens.aspect).y < floor);
    assert.ok(g.pitch < GAZE.rest && g.pitch >= FRAME.down);
  }
});

test("eyes: a ball far ahead keeps the head up (the play ahead stays in the picture)", () => {
  const g = settleEyes(5 * DEG, Math.atan2(0.03 - EYE, 30), DESK);
  assert.ok(Math.abs(g.pitch - GAZE.rest) < 1e-3);
});

test("eyes: a ball behind turns the head to the neck's limit, and the marker shows", () => {
  const elev = Math.atan2(0.03 - EYE, 8);
  for (const b of [130, 170, -150]) {
    const g = settleEyes(b * DEG, elev, PHONE);
    assert.equal(g.mode, "behind");
    assert.ok(Math.abs(g.yaw - Math.sign(b) * GAZE.limit) < 1e-3, `${b}: ${g.yaw / DEG}`);
    const cue = ballCue(null, b * DEG - g.yaw, elev, g.pitch, PHONE);
    assert.ok(cue, `marker for ${b}°`);
    assert.equal(cue.dir, Math.abs(b) > 80 + 135 ? "behind" : b > 0 ? "right" : "left");
    assert.ok(Math.sign(cue.x) === Math.sign(b));
  }
  // other skaters' heads (no lens) still look forward
  assert.equal(settle(170 * DEG).yaw, 0);
  // straight behind, jittering across ±180°, the head keeps its side
  const g = settleEyes(175 * DEG, elev, PHONE);
  for (let i = 0; i < 120; i++) stepGaze(g, (i % 2 ? 179 : -179) * DEG, elev, 1 / 60, PHONE);
  assert.ok(Math.abs(g.yaw - GAZE.limit) < 1e-3);
});

test("eyes: a ball in the picture has no marker; on its edge the marker does not flicker", () => {
  const elev = Math.atan2(0.03 - EYE, 10);
  assert.equal(ballCue(null, 0, elev, GAZE.rest, DESK), null);
  const half = Math.atan(DESK.tanV * DESK.aspect);
  let cue = ballCue(null, half + 0.3, elev, GAZE.rest, DESK);
  assert.ok(cue && cue.dir === "right");
  let flips = 0;
  for (let i = 0; i < 100; i++) {
    const next = ballCue(cue, half + Math.sin(i) * 0.005, elev, GAZE.rest, DESK);
    if (!!next !== !!cue) flips++;
    cue = next;
  }
  assert.ok(flips <= 1, `${flips}`);
  // under the footer, straight ahead: below
  assert.equal(ballCue(null, 0, Math.atan2(-EYE, 1), GAZE.rest, PHONE)?.dir, "below");
});

/* ---------- passes ---------- */
function passPlay() {
  const { pieces, steps } = newPlayData();
  const a0 = steps[0];
  const passer = a0.ball.holder!;
  const rec = pieces.find(p => p.side === "us" && p.id !== passer && dist([a0.pos[p.id].x, a0.pos[p.id].y], [a0.pos[passer].x, a0.pos[passer].y]) > 20)!.id;
  const r = a0.pos[rec];
  const a: Step = { ...a0, arrows: [{ id: "p", kind: "pass", piece: passer, pts: [[a0.pos[passer].x, a0.pos[passer].y], [r.x, r.y]] }] };
  const end = endState(a, pieces);
  const b: Step = { id: "b", text: "", pos: end.pos, ball: end.ball, arrows: [] };
  return { pl: plan(a, b), passer, rec };
}

test("pass: the passer looks at his receiver from half a second before he plays it", () => {
  const { pl, passer, rec } = passPlay();
  const p = pl.pass!;
  const early = aimAt(pl, Math.max(0, p.start - AIM.preview - 0.1), frameAt(pl, Math.max(0, p.start - AIM.preview - 0.1)));
  assert.equal(early.passer, null);
  const t = p.start - 0.2, f = frameAt(pl, t), aim = aimAt(pl, t, f);
  assert.equal(aim.passer, passer);
  assert.ok(aim.look && Math.abs(aim.look.x - f.pos[rec].x) < 1e-9 && Math.abs(aim.look.y - f.pos[rec].y) < 1e-9);
  // everybody else still watches the ball
  assert.deepEqual([aim.at.x, aim.at.y], f.ball);
});

test("pass: in flight heads aim ahead of the ball along its path, never past where it ends", () => {
  const { pl } = passPlay();
  const p = pl.pass!, [from, to] = p.path, len = dist(from, to);
  const t = p.start + p.flight * 0.3, f = frameAt(pl, t), aim = aimAt(pl, t, f);
  const ahead = dist(f.ball, [aim.at.x, aim.at.y]);
  assert.ok(Math.abs(ahead - Math.min(len * 0.7, (len / p.flight) * AIM.lead)) < 1e-6, `${ahead}`);
  assert.ok(dist([aim.at.x, aim.at.y], to) < dist(f.ball, to), "towards where it goes");
  // the last moment: at the end of the pass, where the receiver takes it
  const late = aimAt(pl, p.start + p.flight - 0.05, frameAt(pl, p.start + p.flight - 0.05));
  assert.ok(dist([late.at.x, late.at.y], to) < 1e-9);
  assert.ok(dist(to, carried(pl.b.pos[pl.b.ball.holder!])) < 1e-6);
  // after it has arrived: the ball again
  const after = aimAt(pl, pl.T, frameAt(pl, pl.T));
  assert.deepEqual([after.at.x, after.at.y], frameAt(pl, pl.T).ball);
});
