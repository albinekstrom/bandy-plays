import assert from "node:assert/strict";
import { test } from "node:test";
import { autoPlacedBy, CARRIER_GAP, defend, glidesToRuns, MIN_GAP, opponentRoles, setStepAuto, withAuto } from "../src/lib/defence";
import { frameAt, newPlayData, plan, SKATE, stepAfter, TURN } from "../src/lib/play";
import { lineSteps, writeLine } from "../src/lib/lines";
import { parsePlayData, upgrade } from "../src/lib/schema";
import { bandy } from "../src/lib/sports";
import type { Arrow, PlayData, Pt, Step } from "../src/lib/types";

/* "Motståndare automatiskt" (src/lib/defence.ts): a counter-attack down our left wing (low y)
   against the sport's starting shape. VB carries the ball up the wing, then plays VT. Every
   step after the first has the switch on. */
const run = (id: string, piece: string, pts: Pt[], kind: Arrow["kind"] = "run"): Arrow => ({ id, kind, piece, pts });

function wingAttack() {
  const d = newPlayData(bandy);
  const id = (label: string) => d.pieces.find(p => p.label === label)!.id;
  const them = d.pieces.filter(p => p.side === "them").map(p => p.id);
  const s: Step[] = [{ ...d.steps[0], ball: { holder: id("VB"), x: 14, y: 18 } }];
  const add = (arrows: Arrow[], to?: string) => {
    const k = s.length - 1;
    s[k] = { ...s[k], arrows };
    const next: Step = { ...stepAfter(s, k, d.pieces), autoThem: true };
    if (to) next.ball = { holder: to, x: next.pos[to].x, y: next.pos[to].y };
    s.push(next);
  };
  add([run("a1", id("VB"), [[14, 18], [30, 9]], "drib"), run("a2", id("VT"), [[58, 8], [66, 6]])]);
  add([run("b1", id("VB"), [[30, 9], [45, 7], [58, 8]], "drib"), run("b2", id("VT"), [[66, 6], [78, 7]]), run("b3", id("MM"), [[40, 32.5], [60, 28]])]);
  add([run("c1", id("VB"), [[58, 8], [64, 9]], "drib"), { id: "c2", kind: "pass", piece: null, pts: [[65, 9], [78, 7]] }], id("VT"));
  add([run("d1", id("VT"), [[78, 7], [90, 14]], "drib")]);
  return { d: { ...d, steps: s } as PlayData, id, them };
}

/** The step with its automatic switch off. */
const manual = (s: Step): Step => Object.fromEntries(Object.entries(s).filter(([k]) => k !== "autoThem")) as unknown as Step;
const xy = (s: Step, id: string): Pt => [s.pos[id].x, s.pos[id].y];
const far = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test("roles come from where the opponents start: the keeper in goal, the most advanced as forwards", () => {
  const { d, them } = wingAttack();
  const roles = opponentRoles(d.pieces, d.steps[0], bandy);
  assert.equal(roles.keeper, them[0]); // (103.5, 32.5)
  assert.deepEqual([...roles.forwards].sort(), [them[9], them[10]].sort()); // the two at x = 45
  assert.equal(roles.outfield.length, 10);
  // with position codes on every opponent, the codes decide (the sport's own shape)
  const coded = d.pieces.map(p => (p.side === "them" ? { ...p, label: bandy.positions[them.indexOf(p.id)].code } : p));
  const byCode = opponentRoles(coded, d.steps[0], bandy);
  assert.equal(byCode.keeper, them[0]); // MV
  assert.deepEqual([...byCode.forwards].sort(), [them[9], them[10]].sort()); // VT, HT
});

test("styrning: a forward presses the carrier from the inside at 2-5 m, on a curve", () => {
  const { d, id, them } = wingAttack();
  const s = defend(d.steps, d.pieces, bandy);
  const roles = opponentRoles(d.pieces, d.steps[0], bandy);
  // step 2: VB has carried the ball to (30, 9) on the wing along y = 0
  const c = xy(s[1], id("VB"));
  const near = them.map(t => ({ t, d: far(xy(s[1], t), c) })).sort((a, b) => a.d - b.d)[0];
  assert.ok(roles.forwards.has(near.t), "the nearest opponent is one of their forwards");
  // he gets as near as the step gives him time for (he started 22 m away), never on top of the carrier
  assert.ok(near.d >= 2 && near.d <= 7, `the presser is ${near.d.toFixed(1)} m off`);
  assert.ok(s[1].pos[near.t].y > c[1] + 1, "on the inside: towards the middle of the rink, the boards are left open");
  // his way there bows towards the middle: he comes in from the inside
  const via = s[0].glide?.[near.t];
  assert.ok(via?.length, "the presser's run is curved");
  const from = xy(s[0], near.t), to = xy(s[1], near.t);
  assert.ok(via![0][1] > (from[1] + to[1]) / 2, "the curve's middle is on the centre side of the straight line");
  // after a long dribble (28 m up the wing) the carrier is still pressed from the inside at 2-5 m:
  // by the forward if he kept up, else by the nearest player goal-side of the ball
  const c2 = xy(s[2], id("VB"));
  const inside = them.filter(t => s[2].pos[t].y > c2[1] + 1 && far(xy(s[2], t), c2) <= 5);
  assert.ok(inside.length >= 1 && inside.every(t => far(xy(s[2], t), c2) >= 2), "pressed from the inside, 2-5 m off");
});

test("the stop: the back or half on the ball's side closes the lane ahead of the carrier, 2-5 m off", () => {
  const { d, id, them } = wingAttack();
  const s = defend(d.steps, d.pieces, bandy);
  const roles = opponentRoles(d.pieces, d.steps[0], bandy);
  const c = xy(s[2], id("VB")); // (58, 8)
  const ahead = them.filter(t => !roles.forwards.has(t) && t !== roles.keeper && s[2].pos[t].x > c[0] && far(xy(s[2], t), c) <= 5);
  assert.equal(ahead.length, 1, "one opponent stands in the lane");
  const stop = ahead[0], q = xy(s[2], stop);
  assert.ok(far(q, c) >= 2, "no tackle");
  assert.ok(Math.abs(q[1] - c[1]) < 3, "in the lane along the boards, not inside");
  assert.ok(d.steps[0].pos[stop].y < bandy.width / 2, "he started on the ball's side");
  assert.ok(q[0] < d.steps[0].pos[stop].x, "he stepped up to meet the play");
});

test("the block shifts to the ball's side and follows the ball back; the keeper follows it across the goal", () => {
  const { d, id, them } = wingAttack();
  const s = defend(d.steps, d.pieces, bandy);
  const mean = (st: Step, f: (p: Pt) => number) => them.slice(1).reduce((a, t) => a + f(xy(st, t)), 0) / (them.length - 1);
  assert.ok(mean(s[2], p => p[1]) < mean(s[0], p => p[1]) - 5, "towards y = 0, where the ball is");
  assert.ok(mean(s[4], p => p[0]) > mean(s[0], p => p[0]) + 8, "back towards their goal as we advance");
  const spread = (st: Step) => Math.max(...them.slice(1).map(t => st.pos[t].y)) - Math.min(...them.slice(1).map(t => st.pos[t].y));
  assert.ok(spread(s[2]) < spread(s[0]), "compact");
  const keeper = them[0];
  assert.equal(s[4].pos[keeper].x, d.steps[0].pos[keeper].x);
  assert.ok(s[2].pos[keeper].y < bandy.width / 2 && Math.abs(s[2].pos[keeper].y - bandy.width / 2) <= bandy.goal.width / 2);
  // everyone faces the ball
  const look = xy(s[2], id("VB"));
  for (const t of them) {
    const p = s[2].pos[t], a = (Math.atan2(look[1] - p.y, look[0] - p.x) * 180) / Math.PI;
    assert.ok(Math.abs(((p.dir - a + 540) % 360) - 180) < 25);
  }
});

test("realistic: nobody teleports or outruns the step, timing is unchanged, nobody overlaps or stops the play", () => {
  const { d, id, them } = wingAttack();
  const s = defend(d.steps, d.pieces, bandy);
  const theirs = new Set(them);
  for (let k = 0; k + 1 < s.length; k++) {
    const without = plan({ ...s[k], pos: Object.fromEntries(Object.entries(s[k].pos).filter(([p]) => !theirs.has(p))) }, s[k + 1]);
    const motion = plan(s[k], s[k + 1]);
    assert.equal(motion.T, without.T, `step ${k + 1} takes as long as the coach's own moves`);
    assert.equal(motion.pass?.start, without.pass?.start);
    const time = Math.max(0, ...Object.values(without.movers).map(m => m.dur));
    for (const t of them) {
      assert.ok(motion.movers[t].path.length <= SKATE * time + 1e-6, "no further than skating speed allows");
      assert.ok(motion.movers[t].dur + TURN <= motion.T + 1e-6);
      const p = s[k + 1].pos[t];
      assert.ok(p.x >= 0 && p.x <= bandy.length && p.y >= 0 && p.y <= bandy.width);
      assert.ok(motion.movers[t].path.points.every(([x, y]) => x >= 0 && x <= bandy.length && y >= 0 && y <= bandy.width));
    }
    // spacing where the step ends
    const holder = s[k].ball.holder!, all = Object.keys(s[k + 1].pos);
    for (const t of them) for (const o of all) {
      if (o === t) continue;
      const gap = far(xy(s[k + 1], t), xy(s[k + 1], o));
      assert.ok(gap >= (o === holder ? CARRIER_GAP : MIN_GAP) - 0.11, `step ${k + 2}: ${gap.toFixed(2)} m between two players`);
    }
    // and on the way: never on top of the carrier
    for (let u = 0; u <= motion.T; u += 0.05) {
      const f = frameAt(motion, u);
      for (const t of them) assert.ok(far([f.pos[t].x, f.pos[t].y], [f.pos[holder].x, f.pos[holder].y]) >= 2, "2 m off the carrier all the way");
    }
    // the ball is never theirs, and none of them stands in the pass
    assert.equal(s[k + 1].ball.holder, d.steps[k + 1].ball.holder);
    if (motion.pass) {
      const [a, b] = motion.pass.path;
      for (const t of them) {
        const p = xy(s[k + 1], t), len2 = far(a, b) ** 2;
        const u = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / len2));
        assert.ok(far(p, [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]) >= 1.5, "nobody intercepts");
      }
    }
  }
  assert.ok(s.every(st => st.arrows.every(a => !theirs.has(a.piece ?? ""))), "they have no drawn runs");
  assert.deepEqual(s.map(st => [st.pos[id("VB")], st.arrows]), d.steps.map(st => [st.pos[id("VB")], st.arrows]), "our play is untouched");
});

test("deterministic: placing an already placed play changes nothing, step 1 is never touched", () => {
  const { d } = wingAttack();
  const s = defend(d.steps, d.pieces, bandy);
  assert.equal(s[0].pos, d.steps[0].pos);
  assert.equal(defend(s, d.pieces, bandy), s);
  assert.deepEqual(defend(JSON.parse(JSON.stringify(s)), d.pieces, bandy), s);
  // nothing to do: a step where none of ours skates
  const still = [d.steps[0], { ...d.steps[0], id: "idle", autoThem: true }];
  assert.equal(defend(still, d.pieces, bandy), still);
});

test("per step: only steps with the switch are placed; in the others whoever stood still follows along", () => {
  const { d, them } = wingAttack();
  // off everywhere: nothing happens, the play is returned as it is
  const off = d.steps.map(manual);
  assert.equal(defend(off, d.pieces, bandy), off);
  assert.equal(withAuto({ ...d, steps: off }).steps, off);
  // on in step 2 only: step 2 is placed, steps 3-5 keep everyone where step 2 left him
  const one = off.map((s, i) => (i === 1 ? { ...s, autoThem: true } : s));
  const s = defend(one, d.pieces, bandy);
  assert.ok(them.some(t => s[1].pos[t].x !== off[1].pos[t].x));
  for (const k of [2, 3, 4]) for (const t of them) assert.deepEqual([s[k].pos[t].x, s[k].pos[t].y], [s[1].pos[t].x, s[1].pos[t].y]);
  assert.equal(defend(s, d.pieces, bandy), s);
  // on in steps 2 and 4: step 4 continues from where step 3 has them (= step 2's places)
  const two = off.map((s, i) => (i === 1 || i === 3 ? { ...s, autoThem: true } : s));
  const r = defend(two, d.pieces, bandy);
  assert.deepEqual(r[1].pos, s[1].pos);
  assert.deepEqual(r[2].pos, s[2].pos);
  assert.ok(them.some(t => r[3].pos[t].x !== r[2].pos[t].x));
  const motion = plan(r[2], r[3]);
  for (const t of them) assert.ok(motion.movers[t].dur + TURN <= motion.T + 1e-6);
});

test("from: steps up to it are read as they are, only later ones are placed", () => {
  const { d, them } = wingAttack();
  const hand = d.steps.map((s, i) => (i === 1 ? { ...s, pos: { ...s.pos, [them[5]]: { ...s.pos[them[5]], x: 70, y: 40 } } } : s));
  const s = defend(hand, d.pieces, bandy, 2);
  assert.equal(s[0], hand[0]);
  assert.equal(s[1], hand[1]);
  assert.deepEqual(s[2].pos, hand[2].pos);
  assert.notDeepEqual(s[3].pos, hand[3].pos);
});

test("an opponent with a drawn run into a step is left alone in it, and the others keep clear of him", () => {
  const { d, them } = wingAttack();
  const s0 = { ...d.steps[0], arrows: [...d.steps[0].arrows, run("o", them[4], [[75, 18], [70, 30]])] };
  const s1 = { ...d.steps[1], pos: { ...d.steps[1].pos, [them[4]]: { x: 70, y: 30, dir: 180 } } };
  const s = defend([s0, s1, ...d.steps.slice(2)], d.pieces, bandy, 0);
  assert.deepEqual(s[1].pos[them[4]], { x: 70, y: 30, dir: 180 });
  for (const t of them) if (t !== them[4]) assert.ok(far(xy(s[1], t), [70, 30]) >= MIN_GAP - 0.11);
});

test("a step's switch: on removes their drawn runs into it and places it; off keeps everyone and makes runs that play the same", () => {
  const { d, id, them } = wingAttack();
  const theirs = new Set(them);
  const hand: PlayData = { ...d, steps: d.steps.map(manual).map((s, i) => (i === 1 ? { ...s, arrows: [...s.arrows, run("o", them[4], [[75, 18], [70, 30]])] } : i === 2 ? { ...s, pos: { ...s.pos, [them[4]]: { x: 70, y: 30, dir: 180 } } } : s)) };
  assert.equal(setStepAuto(hand.steps, hand.pieces, 0, "them", true), hand.steps); // step 1 is the start
  // on in step 3 (index 2): the run drawn into it goes, the step is placed, steps 4-5 follow
  const on = withAuto({ ...hand, steps: setStepAuto(hand.steps, hand.pieces, 2, "them", true) });
  assert.equal(on.steps[2].autoThem, true);
  assert.ok(on.steps[1].arrows.every(a => !theirs.has(a.piece ?? "")));
  assert.equal(on.steps[1].arrows.length, d.steps[1].arrows.length); // our runs stay
  assert.deepEqual(on.steps[0], hand.steps[0]);
  assert.deepEqual(on.steps[1].pos, hand.steps[1].pos);
  assert.ok(them.some(t => on.steps[2].pos[t].x !== on.steps[1].pos[t].x));
  for (const t of them) assert.deepEqual(xy(on.steps[3], t), xy(on.steps[2], t)); // stood still: follows
  assert.equal(withAuto(on), on); // already placed
  assert.ok(parsePlayData(on));
  assert.equal(autoPlacedBy(on.steps, on.pieces, 1, them[3]), null);
  assert.equal(autoPlacedBy(on.steps, on.pieces, 3, them[3]), "them");
  assert.equal(autoPlacedBy(on.steps, on.pieces, 3, id("VH")), null);

  // off again: nobody moves, the movement is now runs on the step before, and plays the same
  const off = withAuto({ ...on, steps: setStepAuto(on.steps, on.pieces, 2, "them", false) });
  assert.equal(off.steps[2].autoThem, undefined);
  assert.deepEqual(off.steps.map(s => s.pos), on.steps.map(s => s.pos));
  assert.equal(off.steps[1].glide, undefined);
  const pa = plan(on.steps[1], on.steps[2]), pb = plan(off.steps[1], off.steps[2]);
  assert.equal(pb.T, pa.T);
  for (const t of them) {
    assert.ok(Math.abs(pb.movers[t].path.length - pa.movers[t].path.length) < 1e-6);
    const moved = far(xy(on.steps[1], t), xy(on.steps[2], t)) > 0.05;
    assert.equal(off.steps[1].arrows.some(x => x.piece === t), moved, "a run for each one who moves, none for the others");
  }
  assert.ok(parsePlayData(off));
  assert.equal(glidesToRuns(off.steps, off.pieces, 2), off.steps);
  // and on again gives the same places back
  assert.deepEqual(withAuto({ ...off, steps: setStepAuto(off.steps, off.pieces, 2, "them", true) }).steps.map(s => s.pos), on.steps.map(s => s.pos));
});

test("variants: a branch is placed from the main line's steps before it, and only its own steps are written", () => {
  const { d, id } = wingAttack();
  const variant = { id: "v", name: "Alt", from: 2, steps: [
    { ...d.steps[2], id: "v0", arrows: [run("v1", id("VB"), [[58, 8], [62, 20]], "drib")] },
    { ...d.steps[3], id: "v1", pos: { ...d.steps[3].pos, [id("VB")]: { x: 62, y: 20, dir: 70 } }, ball: { holder: id("VB"), x: 62, y: 20 }, arrows: [] },
  ] };
  const on = withAuto({ ...d, variants: [variant] });
  assert.deepEqual(on.variants![0].steps[0].pos, on.steps[2].pos); // the same picture as the main line's step
  assert.notDeepEqual(on.variants![0].steps[1].pos, variant.steps[1].pos);
  assert.deepEqual(lineSteps(on, "v").slice(0, 2), on.steps.slice(0, 2));
  assert.equal(withAuto(on), on);
  assert.deepEqual(writeLine(on, "v", lineSteps(on, "v")).steps, on.steps);
});

test("our other players, per step: placed only in steps with the switch, the opponents answer where ours stand", () => {
  const { d, id } = wingAttack();
  const off = d.steps.map(manual);
  const us = { ...d, steps: setStepAuto(off, d.pieces, 2, "us", true) };
  const r = withAuto(us);
  assert.equal(r.steps[2].autoUs, true);
  const hh = id("HH"); // takes no part in the play
  assert.deepEqual(xy(r.steps[1], hh), xy(off[1], hh)); // step 2 has no switch
  assert.notDeepEqual(xy(r.steps[2], hh), xy(off[2], hh));
  assert.deepEqual(xy(r.steps[3], hh), xy(r.steps[2], hh)); // stood still after it: follows
  assert.deepEqual(xy(r.steps[2], id("VB")), xy(off[2], id("VB"))); // those in the play are never placed
  assert.equal(autoPlacedBy(r.steps, r.pieces, 2, hh), "us");
  assert.equal(autoPlacedBy(r.steps, r.pieces, 2, id("VB")), null);
  assert.equal(autoPlacedBy(r.steps, r.pieces, 1, hh), null);
  assert.equal(withAuto(r), r);
  const motion = plan(r.steps[1], r.steps[2]), before = plan(off[1], off[2]);
  assert.equal(motion.T, before.T);
  // off: he stays where he is
  const back = withAuto({ ...r, steps: setStepAuto(r.steps, r.pieces, 2, "us", false) });
  assert.equal(back.steps[2].autoUs, undefined);
  assert.deepEqual(back.steps.map(s => s.pos), r.steps.map(s => s.pos));
});

test("old plays read as off; the fields are optional and validated", () => {
  const d = newPlayData(bandy);
  assert.equal(upgrade(d).steps[0].autoThem, undefined);
  assert.equal(withAuto(d), d);
  const step = (extra: object) => ({ ...d, steps: [{ ...d.steps[0], ...extra }] });
  assert.ok(parsePlayData(step({ autoThem: true, autoUs: false })));
  assert.equal(parsePlayData(step({ autoThem: "yes" })), null);
  assert.equal(parsePlayData(step({ autoUs: 1 })), null);
  assert.ok(parsePlayData(step({ glide: { [d.pieces[12].id]: [[80, 30]] } })));
  assert.equal(parsePlayData(step({ glide: { x: [[1]] } })), null);
  // a stale curve (far off the straight way) is ignored by the motion, so it can't stretch a step
  const a = { ...d.steps[0], glide: { [d.pieces[12].id]: [[10, 60]] as Pt[] } };
  const b = { ...d.steps[0], id: "b", pos: { ...d.steps[0].pos, [d.pieces[12].id]: { x: 90, y: 30, dir: 180 } } };
  assert.ok(Math.abs(plan(a, b).movers[d.pieces[12].id].path.length - Math.hypot(3, 2.5)) < 0.01);
});
