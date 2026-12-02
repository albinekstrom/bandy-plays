/* The team's lineup (uppställning): one fixed lineup that is changed before each match.
   Players on the ice have a place on the rink; substitutes (avbytare) have none.
   Stored as JSON in the settings store; new plays start from it. */
import { DEFAULT_SPORT } from "./sports";

// one team, one sport for now; per-team sports come with multiple teams (#11)
const { length: L, width: W, start: { us: US_START } } = DEFAULT_SPORT;

export interface LineupPlayer {
  id: string;
  name: string;
  /** Position as a short tag, 1–2 capitals (e.g. MV, VB). Shown in the circle. */
  pos: string;
  /** On the ice: where he stands (metres). Missing = substitute. */
  x?: number;
  y?: number;
  /** A substitute only: the id of the player on the ice he replaces (a line on the rink). */
  replaces?: string;
}
export interface Lineup { players: LineupPlayer[] }

export const ON_ICE = 11;
export const MAX_PLAYERS = 30;
export const POS_RE = /^[A-ZÅÄÖ]{1,2}$/;

export const onIce = (p: LineupPlayer) => typeof p.x === "number" && typeof p.y === "number";

export function defaultLineup(): Lineup {
  // the lineup's pieces are bigger than a play's: the libero steps 3 m out of the goalkeeper's circle
  return { players: US_START.map(([pos, x, y], i) => ({ id: "p" + (i + 1), name: "", pos, x: pos === "L" ? x + 3 : x, y })) };
}

/** Validate a lineup from the outside (the save action, the store). Returns null if it is not one. */
export function parseLineup(v: unknown): Lineup | null {
  if (!v || typeof v !== "object" || !Array.isArray((v as Lineup).players)) return null;
  const raw = (v as Lineup).players;
  if (raw.length > MAX_PLAYERS) return null;
  const players: LineupPlayer[] = [];
  const ids = new Set<string>();
  for (const r of raw) {
    if (!r || typeof r !== "object") return null;
    const id = typeof r.id === "string" ? r.id.slice(0, 40) : "";
    const pos = typeof r.pos === "string" ? r.pos.trim().toUpperCase() : "";
    if (!id || ids.has(id) || !POS_RE.test(pos)) return null;
    ids.add(id);
    const name = typeof r.name === "string" ? r.name.trim().slice(0, 30) : "";
    const p: LineupPlayer = { id, name, pos };
    if (typeof r.x === "number" && typeof r.y === "number" && Number.isFinite(r.x) && Number.isFinite(r.y)) {
      p.x = Math.round(Math.min(L, Math.max(0, r.x)) * 10) / 10;
      p.y = Math.round(Math.min(W, Math.max(0, r.y)) * 10) / 10;
    }
    if (typeof r.replaces === "string") p.replaces = r.replaces.slice(0, 40);
    players.push(p);
  }
  if (players.filter(onIce).length > ON_ICE) return null;
  return { players: tidySubs(players) };
}

/** A substitution only stands between a substitute and someone on the ice: any other is dropped
    (he went on himself, or the one he replaced left the ice or was removed). */
export function tidySubs(players: LineupPlayer[]): LineupPlayer[] {
  const ice = new Set(players.filter(onIce).map(p => p.id));
  return players.map(p => {
    if (p.replaces === undefined || (!onIce(p) && ice.has(p.replaces))) return p;
    const { replaces: _r, ...rest } = p;
    void _r;
    return rest;
  });
}

/** Where a new play starts: the players on the ice, or the default shape without a lineup. */
export function startOf(l: Lineup | null): [string, number, number][] {
  const ice = l?.players.filter(onIce) ?? [];
  return ice.length ? ice.map(p => [p.pos, p.x!, p.y!]) : US_START;
}
