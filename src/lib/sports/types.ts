/* A sport as configuration: the surface, its markings, the players and where they
   start. Everything that used to be a bandy constant lives in one of these; the board,
   the motion logic, the video export and the 3D view read the play's sport.
   Units are metres: x 0–length along the surface (we attack towards +x), y 0–width
   across it; angles in radians, 0 = +x, growing towards +y (clockwise on screen). */
import type { Pt } from "../types";

export interface Position {
  /** Short code stored as the piece's label, e.g. "MV". The name shown in the UI is
      `sports.<id>.positions[code]` in the i18n dictionaries. */
  code: string;
}

/** One painted marking, drawn the same way on the 2D board, in the video and in 3D. */
export type Marking =
  /** A straight line; `dash: [on, off]` in metres draws it dashed, starting with a dash at `from`. */
  | { kind: "line"; from: Pt; to: Pt; dash?: [number, number] }
  /** A circle, or an arc from `from` to `to` (radians, from < to). `flat: true` keeps it
      off the 3D view (too fine to paint there). */
  | { kind: "arc"; at: Pt; r: number; from?: number; to?: number; flat?: boolean }
  | { kind: "dot"; at: Pt; r: number };

/** A band along the middle line where players change (bandy's substitution zone). Its label
    is `sports.<id>.zoneLabel` in the dictionaries. */
export interface SubZone {
  /** Half width in metres when the play doesn't set its own. */
  default: number;
  min: number;
  max: number;
}

/** A low border along the two long sides only (none behind the goals). */
export interface Sarg {
  /** It stops this many metres short of each corner. */
  gap: number;
  /** Metres of it, centred on the middle line on the y = 0 side (the benches), painted red:
      the players' entrance. */
  entrance: number;
}

export interface Sport {
  id: string;
  length: number;
  width: number;
  /** Players per side on the surface, keeper included. */
  players: number;
  positions: Position[];
  /** Starting shape: ours defending the left goal (code, x, y), theirs the right (x, y). */
  start: { us: [string, number, number][]; them: Pt[] };
  /** Goal mouth across the end line; `depth` is the 2D box behind it, `net` the 3D net. */
  goal: { width: number; height: number; depth: number; net: number };
  /** Markings besides the outline (the outline is always the surface's edge). */
  markings: Marking[];
  /** The 3D surface: ice, bandy's low sarg along the long sides, and corner flags. */
  surface: { kind: "ice"; sarg: Sarg | null; cornerFlags: boolean };
  /** Optional sport-specific features. */
  zone?: SubZone;
}
