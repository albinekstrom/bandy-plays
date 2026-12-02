/* The selectable surroundings for the 3D view, and the per-device choice. */
import type * as THREE from "three";
import type { BoardWords, Env, Surface } from "./common";
import { buildHall } from "./hall";
import { buildOutdoor } from "./outdoor";
import { buildArena } from "./arena";

export type EnvId = "hall" | "outdoor" | "arena";

/** `club`: the team's name for the boards and scoreboard (null: neutral words); `words`: the scoreboard's own text. */
export const ENVIRONMENTS: { id: EnvId; build: (scene: THREE.Scene, renderer: THREE.WebGLRenderer, surface: Surface, club: string | null, words: BoardWords) => Env }[] = [
  { id: "hall", build: buildHall },
  { id: "outdoor", build: buildOutdoor },
  { id: "arena", build: buildArena },
];

const KEY = "bandy-plays:3d-env";

export function loadEnv(): EnvId {
  try {
    const v = localStorage.getItem(KEY);
    if (ENVIRONMENTS.some(e => e.id === v)) return v as EnvId;
  } catch { /* storage unavailable: fall back to the hall */ }
  return "hall";
}

export function saveEnv(id: EnvId) {
  try { localStorage.setItem(KEY, id); } catch { /* not persisted; fine */ }
}
