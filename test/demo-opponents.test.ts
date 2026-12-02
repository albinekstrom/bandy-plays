import { test } from "node:test";
import assert from "node:assert/strict";
import { seedPlay } from "../src/lib/demo";
import { frameAt, plan, SKATE } from "../src/lib/play";
import { bandy } from "../src/lib/sports";
import { sv } from "../src/lib/i18n/sv";
import { dist } from "../src/lib/geom";
import type { Pt } from "../src/lib/types";

const play = () => seedPlay(sv.demo.seed.name, sv.demo.seed.steps);
const DT = 0.05;

/** Per step: closest any two pieces get, closest an opponent gets to the ball (carried or
    passed), pieces off the rink, and the longest run of each side. */
function measure() {
  const p = play();
  const sideOf = Object.fromEntries(p.pieces.map(x => [x.id, x.side]));
  let nt = 0;
  const name = Object.fromEntries(p.pieces.map(x => [x.id, x.side === "us" ? x.label : `T${nt++}`]));
  return p.steps.slice(0, -1).map((a, k) => {
    const b = p.steps[k + 1];
    const pl = plan(a, b);
    let pieces = Infinity, ball = Infinity, out = 0;
    const near = new Set<string>(); // for the log: what comes closer than it should
    for (let t = 0; t <= pl.T + 1e-9; t += DT) {
      const f = frameAt(pl, t);
      const ids = Object.keys(f.pos);
      for (const i of ids) {
        const q = f.pos[i];
        if (q.x < 0 || q.y < 0 || q.x > bandy.length || q.y > bandy.width) out++;
        if (sideOf[i] === "them") {
          const d = dist([q.x, q.y], f.ball);
          ball = Math.min(ball, d);
          if (d < 3) near.add(`${name[i]}-ball`);
        }
        for (const j of ids) {
          const d = i < j ? dist([q.x, q.y], [f.pos[j].x, f.pos[j].y]) : Infinity;
          pieces = Math.min(pieces, d);
          if (d < 2) near.add(`${name[i]}-${name[j]}`);
        }
      }
    }
    const len = (side: "us" | "them") =>
      Math.max(0, ...Object.entries(pl.movers).filter(([id]) => sideOf[id] === side).map(([, m]) => m.dur * SKATE));
    const moved = p.pieces.filter(x => x.side === "them" && a.arrows.some(r => r.piece === x.id)).length;
    return { step: k + 1, pieces, near: [...near].join(" "), ball, out, us: len("us"), them: len("them"), moved };
  });
}

test("the opponents move in every step, about as far as we do, and keep clear", () => {
  const rows = measure();
  if (process.env.SHOW) console.table(rows);
  for (const r of rows) {
    assert.ok(r.moved >= 9, `step ${r.step}: only ${r.moved} opponents move`);
    assert.ok(r.them <= r.us + 1, `step ${r.step}: opponents run ${r.them.toFixed(1)} m, we run ${r.us.toFixed(1)} m`);
    assert.ok(r.pieces > 1.5, `step ${r.step}: two pieces ${r.pieces.toFixed(2)} m apart`);
    assert.ok(r.ball > 2, `step ${r.step}: an opponent is ${r.ball.toFixed(2)} m from the ball`);
    assert.equal(r.out, 0, `step ${r.step}: someone leaves the rink`);
  }
});

test("the keeper stays at his goal and the finish is open", () => {
  const p = play();
  const gk = p.pieces.filter(x => x.side === "them")[0].id;
  for (const s of p.steps) {
    assert.ok(s.pos[gk].x >= bandy.length - 4, "keeper leaves his goal");
    assert.ok(Math.abs(s.pos[gk].y - bandy.width / 2) <= bandy.goal.width / 2 + 1, "keeper outside the goal mouth");
  }
  const last = p.steps[p.steps.length - 1];
  const from: Pt = [last.ball.x, last.ball.y], goal: Pt = [bandy.length, bandy.width / 2];
  const [dx, dy] = [goal[0] - from[0], goal[1] - from[1]];
  for (const x of p.pieces.filter(x => x.side === "them" && x.id !== gk)) {
    const q = last.pos[x.id];
    const u = Math.max(0, Math.min(1, ((q.x - from[0]) * dx + (q.y - from[1]) * dy) / (dx * dx + dy * dy)));
    assert.ok(dist([q.x, q.y], [from[0] + dx * u, from[1] + dy * u]) > 2, "a defender is on the shot line");
  }
});
