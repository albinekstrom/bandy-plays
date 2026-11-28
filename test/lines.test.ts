import { test } from "node:test";
import assert from "node:assert/strict";
import { newPlayData, stepAfter, copyStep } from "../src/lib/play";
import { autoPlace } from "../src/lib/auto";
import { lineSteps, settleLines, writeLine } from "../src/lib/lines";
import type { PlayData, Step } from "../src/lib/types";

function twoStepPlay(): PlayData {
  const d = newPlayData();
  return { ...d, steps: [d.steps[0], stepAfter(d.steps, 0, d.pieces)] };
}

test("auto-place keeps the positions it calculated", () => {
  const before = twoStepPlay();
  const placed = autoPlace(before.steps, before.pieces, { us: true, them: true });
  const after = settleLines(before, writeLine(before, null, placed), null, 0);
  assert.deepEqual(after.steps.map(s => s.pos), placed.map(s => s.pos));
});

test("a pass added in a shared step reaches the same receiver in a variant", () => {
  const base = twoStepPlay();
  const own: Step = { ...copyStep(base.steps[1]), id: "v1" };
  const before: PlayData = { ...base, variants: [{ id: "v", name: "B", from: 1, steps: [own] }] };
  const s0 = before.steps[0];
  const passer = s0.ball.holder!;
  const rec = before.pieces.find(p => p.side === "us" && p.id !== passer)!.id;
  const to = s0.pos[rec];
  const steps = before.steps.slice();
  steps[0] = { ...s0, arrows: [{ id: "p", kind: "pass", piece: passer, pts: [[s0.pos[passer].x, s0.pos[passer].y], [to.x, to.y]] }] };
  steps[1] = { ...steps[1], ball: { holder: rec, x: to.x, y: to.y } };
  const after = settleLines(before, writeLine(before, null, steps), null, 0);
  assert.equal(lineSteps(after, null)[1].ball.holder, rec);
  assert.equal(lineSteps(after, "v")[1].ball.holder, rec);
});
