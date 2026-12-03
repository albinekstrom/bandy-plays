/* The sports a play can be drawn for. A play names its sport by id (PlayData.sport);
   plays without one, or with an id this version doesn't know, are bandy. */
import type { PlayData, Pt } from "../types";
import type { Marking, Sport } from "./types";
import { bandy } from "./bandy";

export type { Marking, Position, Sarg, Sport, SubZone } from "./types";
export { bandy };

export const DEFAULT_SPORT = bandy;

export const SPORTS: Record<string, Sport> = { bandy };

export const sportById = (id: unknown): Sport =>
  (typeof id === "string" && Object.hasOwn(SPORTS, id) ? SPORTS[id] : DEFAULT_SPORT);

export const sportOf = (d: Pick<PlayData, "sport">): Sport => sportById(d.sport);

/** False for a play made for a sport this version doesn't know (a newer app wrote it).
    Such a play is shown as bandy but opened read-only, so nothing is saved over it. */
export const knownSport = (d: Pick<PlayData, "sport">) =>
  d.sport === undefined || (typeof d.sport === "string" && Object.hasOwn(SPORTS, d.sport));

/** The texts a sport needs from the dictionary (`sports.<id>` in src/lib/i18n). */
export interface SportText {
  name: string;
  positions: Record<string, string>;
  codes: Record<string, string>;
  zoneLabel: (half: number) => string;
}
type WithSports = { sports: { bandy: SportText } };
export const sportText = (t: WithSports, sport: Sport): SportText =>
  (t.sports as Record<string, SportText>)[sport.id] ?? t.sports.bandy;

/** Name of a piece's position (its label is the code), else the label itself. */
export const positionName = (t: WithSports, sport: Sport, label: string) => sportText(t, sport).positions[label] ?? label;
/** What the board shows on a piece: the code in the language's own abbreviation, else the label. */
export const positionCode = (t: WithSports, sport: Sport, label: string) => sportText(t, sport).codes[label] ?? label;

/** The half width of the play's substitution zone, or null when the sport has none. */
export function zoneOf(d: { zone?: number }, sport: Sport): number | null {
  const z = sport.zone;
  if (!z) return null;
  return typeof d.zone === "number" && d.zone >= z.min && d.zone <= z.max ? d.zone : z.default;
}

/* ---------- markings as SVG / canvas paths ---------- */
const r6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0; // + 0 turns -0 into 0
const pt = (at: Pt, r: number, a: number) => `${r6(at[0] + r * Math.cos(a))} ${r6(at[1] + r * Math.sin(a))}`;

/** SVG path data for an arc marking (circles are drawn as <circle>). */
export function arcPath(m: Extract<Marking, { kind: "arc" }>): string {
  const a = m.from ?? 0, b = m.to ?? 2 * Math.PI;
  return `M${pt(m.at, m.r, a)} A${m.r} ${m.r} 0 ${b - a > Math.PI ? 1 : 0} 1 ${pt(m.at, m.r, b)}`;
}

export const isCircle = (m: Extract<Marking, { kind: "arc" }>) => m.from === undefined && m.to === undefined;

/** The painted pieces of a line marking: the whole line, or its dashes when dashed. */
export function dashes(m: Extract<Marking, { kind: "line" }>): [Pt, Pt][] {
  const [x1, y1] = m.from, [x2, y2] = m.to, len = Math.hypot(x2 - x1, y2 - y1);
  if (!m.dash || len === 0) return [[m.from, m.to]];
  const [on, off] = m.dash, at = (d: number): Pt => [x1 + ((x2 - x1) * d) / len, y1 + ((y2 - y1) * d) / len];
  const out: [Pt, Pt][] = [];
  for (let d = 0; d < len; d += on + off) out.push([at(d), at(Math.min(d + on, len))]);
  return out;
}
