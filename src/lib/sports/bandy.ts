/* Bandy: 105 × 65 m of ice, eleven a side. */
import type { Marking, Sport } from "./types";

const L = 105, W = 65, MIDY = W / 2, P = Math.PI;

const positions = [
  { code: "MV" }, { code: "L" },
  { code: "VB" }, { code: "HB" },
  { code: "VH" }, { code: "HH" },
  { code: "VM" }, { code: "MM" }, { code: "HM" },
  { code: "VT" }, { code: "HT" },
];

/* The field as the rules draw it. Sources: Svenska Bandyförbundet, "Spelregler för bandy"
   2022/23, regel 1.1 (centre circle, corner quarter circles), 1.2 (sarg), 1.4 (straffområde,
   frislagspunkter), 1.5 (goal); FIB Bandy Playing Rules, rule 1.1 A–C, 1.2, 1.3 (red entrance
   section), 1.4, and the FIB field diagram for the dashed 5 m corner-stroke line. Lines are
   red; there is no goal area (no small arc round the goal). */
export const RULES = {
  centreCircle: 5,   // SvBF 1.1, FIB 1.1 B
  corner: 1,         // quarter circle in each corner: SvBF 1.1, FIB 1.1 A
  penaltyArea: 17,   // semicircle from the middle of the goal line: SvBF 1.4, FIB 1.1 C
  penaltySpot: 12,   // from the middle of the goal line: SvBF 1.4, FIB 1.1 C
  /** Free-stroke points: on the penalty line, 17 m (straight) from where it meets the end
      line; each inside a 5 m circle. SvBF 1.4, FIB 1.1 C. */
  freeStroke: 17,
  freeStrokeCircle: 5,
  /** Attackers stay this far from the end line at a corner stroke: a dashed line from the side
      line to the penalty line (FIB 1.1 A and its diagram; SvBF 9.6: "minst 5 m"). */
  cornerLine: 5,
  goal: { width: 3.5, height: 2.1, depthTop: 1, depthIce: 2 }, // SvBF 1.5, FIB 1.4
  /** Sarg along the side lines only, ending 1–3 m from the corners; four red 4 m sections at
      the middle in front of the benches. SvBF 1.2, FIB 1.2–1.3. */
  sarg: { gap: 2, entrance: 16 },
} as const;

const R = RULES;
/** Free-stroke points sit on the arc where a 17 m chord from the end line ends: that chord
    spans 2·asin(17 / 34) = 60° of the 17 m circle, i.e. 30° off the long axis. */
const FS = P / 2 - 2 * Math.asin(R.freeStroke / (2 * R.penaltyArea));
const fsX = R.penaltyArea * Math.cos(FS), fsY = R.penaltyArea * Math.sin(FS);
/** Where the 5 m line meets the penalty line. */
const cornerY = Math.sqrt(R.penaltyArea ** 2 - R.cornerLine ** 2);
const DASH: [number, number] = [1.2, 0.8];

const markings: Marking[] = [
  { kind: "line", from: [L / 2, 0], to: [L / 2, W] },
  { kind: "arc", at: [L / 2, MIDY], r: R.centreCircle },
  // penalty areas
  { kind: "arc", at: [0, MIDY], r: R.penaltyArea, from: -P / 2, to: P / 2 },
  { kind: "arc", at: [L, MIDY], r: R.penaltyArea, from: P / 2, to: 1.5 * P },
  // free-stroke circles round the free-stroke points
  ...[[fsX, MIDY - fsY], [fsX, MIDY + fsY], [L - fsX, MIDY - fsY], [L - fsX, MIDY + fsY]].flatMap(([x, y]): Marking[] => [
    { kind: "arc", at: [x, y], r: R.freeStrokeCircle },
    { kind: "dot", at: [x, y], r: 0.3 },
  ]),
  // corner-stroke lines, 5 m out, from each side line to the penalty line (dashed from the side line)
  ...[R.cornerLine, L - R.cornerLine].flatMap((x): Marking[] => [
    { kind: "line", from: [x, 0], to: [x, MIDY - cornerY], dash: DASH },
    { kind: "line", from: [x, W], to: [x, MIDY + cornerY], dash: DASH },
  ]),
  // corner quarter circles
  { kind: "arc", at: [0, 0], r: R.corner, from: 0, to: P / 2 },
  { kind: "arc", at: [L, 0], r: R.corner, from: P / 2, to: P },
  { kind: "arc", at: [0, W], r: R.corner, from: -P / 2, to: 0 },
  { kind: "arc", at: [L, W], r: R.corner, from: P, to: 1.5 * P },
  // penalty spots and the centre spot (a real spot is 15 cm across; drawn larger to be seen)
  ...[R.penaltySpot, L / 2, L - R.penaltySpot].map((x): Marking => ({ kind: "dot", at: [x, MIDY], r: 0.3 })),
];

export const bandy: Sport = {
  id: "bandy",
  length: L,
  width: W,
  players: 11,
  positions,
  /* Starting shape: our 11 defending the left goal, theirs the right. */
  start: {
    us: [
      ["MV", 1.5, MIDY], ["L", 8, MIDY], ["VB", 14, 18], ["HB", 14, 47],
      ["VH", 24, 12], ["HH", 24, 53], ["VM", 36, 14], ["MM", 40, MIDY], ["HM", 36, 51],
      ["VT", 58, 8], ["HT", 58, 57],
    ],
    them: [
      [103.5, MIDY], [93, MIDY], [85, 13], [85, 52], [75, 18], [75, 47],
      [62, 20], [62, MIDY], [62, 45], [45, 25], [45, 40],
    ],
  },
  goal: { width: R.goal.width, height: R.goal.height, depth: 2, net: R.goal.depthIce },
  markings,
  surface: { kind: "ice", sarg: { ...R.sarg }, cornerFlags: true },
  /* The substitution zone (växlingszon) runs along the middle line, ±half metres.
     Set per play (PlayData.zone); plays without it use the default. */
  zone: {
    default: 5, min: 2, max: 15,
  },
};
