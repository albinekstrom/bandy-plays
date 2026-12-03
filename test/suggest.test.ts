import { test } from "node:test";
import assert from "node:assert/strict";
import { rankPasses, suggestPasses, RISKY_PENALTY, W_LANE, W_PROGRESS, W_SPACE } from "../src/lib/suggest";
import { bandy } from "../src/lib/sports";
import type { Piece, Pos, Pt } from "../src/lib/types";

const at = (x: number, y: number, dir = 0): Pos => ({ x, y, dir });
const us = (id: string): Piece => ({ id, side: "us", label: id });
const them = (id: string): Piece => ({ id, side: "them", label: "" });

/** Everyone stands still: `at` returns the same positions for every time. */
function still(pieces: Piece[], now: Record<string, Pos>, holder = "H") {
  const ball: Pt = [now[holder].x + 1.2, now[holder].y];
  return { pieces, holder, ball, now, at: () => now, sport: bandy };
}

test("weights add up to 1, so a free forward pass on an open lane scores 1", () => {
  assert.equal(W_LANE + W_SPACE + W_PROGRESS, 1);
  const r = rankPasses(still([us("H"), us("F")], { H: at(30, 32), F: at(60, 32) }));
  assert.equal(r.length, 1);
  assert.ok(Math.abs(r[0].score - 1) < 1e-9, String(r[0].score));
  assert.deepEqual(r[0].reasons, ["space", "open", "forward"]);
});

test("a cut-off pass is never suggested", () => {
  const pieces = [us("H"), us("F"), us("S"), them("X")];
  // X stands right on the line to F; S is off to the side, free
  const r = rankPasses(still(pieces, { H: at(30, 32), F: at(50, 32), S: at(40, 12), X: at(40, 32, 180) }));
  assert.deepEqual(r.map(s => s.id), ["S"]);
});

test("forward beats backward, and backwards counts harder", () => {
  const r = rankPasses(still([us("H"), us("F"), us("B")], { H: at(50, 32), F: at(62, 32), B: at(38, 32) }));
  assert.deepEqual(r.map(s => s.id), ["F", "B"]);
  assert.ok(r[1].reasons.includes("back"));
  assert.ok(r[0].score - r[1].score > W_PROGRESS * (12 / 25), "the back pass loses more than the forward pass gains");
});

test("a receiver an opponent will be close to on arrival ranks below a free one", () => {
  const pieces = [us("H"), us("P"), us("Q"), them("X")];
  // both 15 m ahead; X is far away now (the lane is open) but his run takes him next to P
  const now = { H: at(40, 32), P: at(55, 20), Q: at(55, 44), X: at(80, 5, 180) };
  const later = (s: number) => (s > 0 ? { ...now, X: at(57.5, 18, 180) } : now);
  const r = rankPasses({ ...still(pieces, now), at: later });
  assert.deepEqual(r.map(s => s.id), ["Q", "P"]);
  assert.ok(r[1].lane > 1, "P's lane is open");
  assert.ok(r[1].space < 1 && r[0].space > 2, `${r[1].space} / ${r[0].space}`);
});

test("a long pass (over 45 m) is risky and pays for it", () => {
  const r = rankPasses(still([us("H"), us("L")], { H: at(20, 32), L: at(70, 32) }));
  assert.equal(r[0].risky, true);
  assert.ok(r[0].reasons.includes("risky"));
  assert.ok(Math.abs(r[0].score - (1 - RISKY_PENALTY)) < 1e-9, String(r[0].score));
});

test("the pass is aimed where the receiver will be when it arrives", () => {
  const pieces = [us("H"), us("R")];
  const now = { H: at(40, 32), R: at(56, 32) };
  // R skates 6 m/s along +y
  const later = (s: number) => ({ H: now.H, R: at(56, 32 + 6 * s) });
  const [s] = suggestPasses({ pieces, holder: "H", ball: [41.2, 32], now, at: later, sport: bandy });
  assert.ok(s.to[1] > 37 && s.to[1] < 40, `aimed ahead of him (${s.to[1]})`);
});

test("the opponents attack the other way", () => {
  const pieces = [them("H"), them("A"), them("B")];
  const r = rankPasses(still(pieces, { H: at(50, 32, 180), A: at(35, 32), B: at(65, 32) }));
  assert.equal(r[0].id, "A");
});

test("only the best two are suggested; nothing without a holder on the ice", () => {
  const pieces = [us("H"), us("A"), us("B"), us("C")];
  const now = { H: at(30, 32), A: at(50, 10), B: at(50, 32), C: at(50, 54) };
  assert.equal(suggestPasses(still(pieces, now)).length, 2);
  assert.deepEqual(rankPasses({ ...still(pieces, now), holder: "nobody" }), []);
});
