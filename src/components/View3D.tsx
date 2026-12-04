"use client";
/* Stand in a player's skates: the rink in 3D from his eye height, looking the way a
   player looks: ahead along where he skates, the head turned to the ball when he can
   (lib/gaze; every skater's head does the same). Drag to turn the head further. Teammates hidden behind
   someone get a ring; teammates off-screen get an arrow at the edge.
   The play can run in 3D (step by step or all of it), seen from his eyes or from
   a camera in the stands, behind our goal or above the rink. The scene is built
   once per environment and quality tier; playback only moves objects. In a pass heads read
   the ball's path (lib/gaze aimAt); from his eyes the ball is kept low in the picture, and a
   marker at the bottom edge points to it when it is out of the picture.
   Quality (lib/quality): picked from the device, one tier down if frames are slow or the
   graphics context is lost; everything on the GPU is freed when the view closes. */
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { Piece, Pos, Pt, Step } from "@/lib/types";
import { positionCode, positionName, type Sport } from "@/lib/sports";
import { useT } from "@/lib/i18n/client";
import { useClub } from "@/lib/club";
import { clamp, lerp } from "@/lib/geom";
import { ballPoint, frameAt, plan as planMove, type Plan } from "@/lib/play";
import { ENVIRONMENTS, loadEnv, saveEnv, type EnvId } from "./three/environments";
import { buildBall, buildRink } from "./three/rink";
import { buildSkater, KIT_THEM, KIT_US } from "./three/skater";
import { GAZE, LOB_TOP, aimAt, angleDiff, ballCue, damp, newGaze, smoothHeading, stepGaze, type Aim, type Cue, type Eyes, type Gaze } from "@/lib/gaze";
import { FrameCheck, below, lower, pickTier, pixelRatio, TIERS, type Tier } from "@/lib/quality";
import { setTier as tierFor } from "./three/common";
import { measure, newGait, stepGait, type Gait } from "@/lib/gait";
import Icon from "./Icon";

const EYE = 1.55; // eye height in a skating stance
const DEG = Math.PI / 180;
const OVERLAY = 1; // layer for labels and rings: the ice mirror's camera doesn't see it

type Status = "clear" | "partial" | "hidden";
interface Edge { id: string; label: string; x: number; y: number; angle: number }
interface Hud { edges: Edge[]; hidden: number; partial: number }
interface Pose { pos: Record<string, Pos>; ball: Pt; holder: string | null; lift?: number; aim?: Aim }
interface Playback { idx: number; t: number; plan: Plan; all: boolean; hold: number; running: boolean }

export type CamMode = "eyes" | "stand" | "goal" | "top";
const CAMS: CamMode[] = ["eyes", "stand", "goal", "top"];

/* Where the broadcast cameras stand in each environment, and the box they must stay
   in when you swing them (the hall has walls 13–14 m outside the lines and a low roof). */
const spots = (L: number, W: number): Record<EnvId, { stand: { z: number; y: number }; goal: { x: number; y: number }; box?: [number, number, number, number, number] }> => ({
  hall: { stand: { z: -11.5, y: 7.2 }, goal: { x: -12.5, y: 7.2 }, box: [-13, L + 13, -12, W + 16, 7.6] },
  outdoor: { stand: { z: -18, y: 12 }, goal: { x: -14, y: 8 } },
  arena: { stand: { z: -18, y: 11.5 }, goal: { x: -14, y: 8 } },
});
// Ovanifrån: cut away everything higher than this (roofs, walls, stands, trees)
const TOP_CLIP = [new THREE.Plane(new THREE.Vector3(0, -1, 0), 5)];
const NO_CLIP: THREE.Plane[] = [];

/* The quality tier: a forced one (localStorage "bandy-plays:3d-quality", for testing or a
   stubborn device), else from what the browser tells, never above a cap this tab has learnt
   (slow frames, a lost context). */
const TIER_KEY = "bandy-plays:3d-quality", CAP_KEY = "bandy-plays:3d-cap";
const isTier = (v: unknown): v is Tier => TIERS.includes(v as Tier);
function forcedTier(): Tier | null {
  try { const v = localStorage.getItem(TIER_KEY); return isTier(v) ? v : null; } catch { return null; }
}
function startTier(): Tier {
  if (typeof navigator === "undefined") return "medium";
  const forced = forcedTier();
  if (forced) return forced;
  const nav = navigator as Navigator & { deviceMemory?: number };
  let t = pickTier({
    cores: nav.hardwareConcurrency, memory: nav.deviceMemory,
    touch: matchMedia("(pointer: coarse)").matches || Math.min(screen.width, screen.height) < 600,
  });
  try { const cap = sessionStorage.getItem(CAP_KEY); if (isTier(cap)) t = lower(t, cap); } catch { /* no storage: no cap */ }
  return t;
}
function capTier(t: Tier) {
  try { sessionStorage.setItem(CAP_KEY, t); } catch { /* not remembered; fine */ }
}

const stillPose = (s: Step): Pose => ({ pos: s.pos, ball: ballPoint(s.ball, s.pos), holder: s.ball.holder });

/** Who has the ball t seconds into a move (null while a pass is in the air). */
function holderAt(pl: Plan, t: number) {
  const { a, b, pass } = pl;
  if (pass) return t < pass.start ? a.ball.holder : t >= pass.start + pass.flight ? b.ball.holder : null;
  return t >= pl.T ? b.ball.holder : a.ball.holder;
}

/* Is the line from the eye to a teammate's chest / head blocked by another body?
   Bodies are upright cylinders (r 0.3 m, from 0.2 m up to the top of the head). */
export function sightlines(pieces: Piece[], pos: Record<string, Pos>, viewer: string): Record<string, Status> {
  const me = pos[viewer], side = pieces.find(p => p.id === viewer)?.side;
  const out: Record<string, Status> = {};
  if (!me) return out;
  for (const mate of pieces) {
    const t = pos[mate.id];
    if (!t || mate.id === viewer || mate.side !== side) continue;
    const blocked = [1.15, 1.62].filter(h => pieces.some(o => {
      const q = pos[o.id];
      if (!q || o.id === viewer || o.id === mate.id) return false;
      const dx = t.x - me.x, dy = t.y - me.y, len2 = dx * dx + dy * dy;
      const u = ((q.x - me.x) * dx + (q.y - me.y) * dy) / len2;
      if (u <= 0 || u >= 1 - 0.35 / Math.sqrt(len2)) return false;
      const off = Math.hypot(me.x + u * dx - q.x, me.y + u * dy - q.y);
      const z = EYE + u * (h - EYE);
      return off < 0.3 && z > 0.2 && z < 1.76;
    })).length;
    out[mate.id] = blocked === 2 ? "hidden" : blocked === 1 ? "partial" : "clear";
  }
  return out;
}

function textSprite(text: string, bg: string, fg = "#fff") {
  const c = document.createElement("canvas");
  c.width = 128; c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = bg; g.fillRect(8, 8, 112, 48);
  g.fillStyle = fg; g.font = "bold 34px Inter, system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(text, 64, 34);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, sizeAttenuation: false }));
  s.scale.set(0.07, 0.035, 1);
  s.renderOrder = 10;
  s.layers.set(OVERLAY);
  return s;
}

function ringSprite(color: string, dashed: boolean) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.strokeStyle = color; g.lineWidth = 10;
  if (dashed) g.setLineDash([16, 12]);
  g.beginPath(); g.arc(64, 64, 52, 0, Math.PI * 2); g.stroke();
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, sizeAttenuation: false }));
  s.scale.set(0.06, 0.06, 1);
  s.renderOrder = 9;
  s.layers.set(OVERLAY);
  s.visible = false;
  return s;
}

interface Player {
  id: string;
  sk: ReturnType<typeof buildSkater>;
  t: number;          // stride clock
  moved: boolean;     // moved since the last frame: stride faster
  due: boolean;       // his pose has changed since it was last drawn
  n: number;          // his index: spreads the low tier's skipped frames
  heading: number;    // where his body faces (radians): his direction, smoothed
  gait: Gait;
  gaze: Gaze;
  /** His motion since the last frame (speed, curvature), from where he was then. */
  m: { heading: number; v: number; k: number }; px: number; py: number;
  self: boolean;
  tag: string;
  label: THREE.Sprite | null;
  rings: [THREE.Sprite, THREE.Sprite] | null; // hidden, partly hidden
  chest: THREE.Vector3;
}

export default function View3D({ sport, pieces, step, steps, speed = 1, viewer, k, count, onStep, onViewer, onClose }: {
  /** The play's sport: surface size, markings, goals and position names. */
  sport: Sport;
  pieces: Piece[];
  step: Step;
  /** The line of steps being viewed (step === steps[k]); playback needs at least two. */
  steps?: Step[];
  /** Playback rate multiplier. */
  speed?: number;
  viewer: string;
  k: number;
  count: number;
  onStep: (k: number) => void;
  /** Switch whose eyes we see through (any player on the ice); hidden when not given. */
  onViewer?: (id: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const club = useClub(); // the team's name on the boards (null: neutral words)
  const hostRef = useRef<HTMLDivElement>(null);
  const [envId, setEnvId] = useState<EnvId>(loadEnv);
  const pickEnv = (id: EnvId) => { setEnvId(id); saveEnv(id); };
  const [cam, setCam] = useState<CamMode>("eyes");
  const [playing, setPlaying] = useState(false);
  const [hud, setHud] = useState<Hud>({ edges: [], hidden: 0, partial: 0 });
  const [tier, setTier] = useState<Tier>(startTier);
  const [gen, setGen] = useState(0); // a restored graphics context builds the scene again
  const [lost, setLost] = useState(false);
  const cueRef = useRef<HTMLDivElement>(null);
  const line = useMemo(() => steps ?? [step], [steps, step]);
  const me = pieces.find(p => p.id === viewer);
  // everyone on the ice in this step: our players by position, opponents numbered
  const onIce = pieces.filter(p => step.pos[p.id]);
  const ours = onIce.filter(p => p.side === "us");
  const theirs = onIce.filter(p => p.side === "them");
  // one number per player, in the order they stand in the play: on his back and in an opponent's name
  const numbers = useMemo(() => {
    const next = { us: 0, them: 0 }, out: Record<string, number> = {};
    for (const p of pieces) out[p.id] = ++next[p.side];
    return out;
  }, [pieces]);
  const nameOf = (p: Piece) => (p.label ? positionName(t, sport, p.label) : t.editor.opponentNumbered(numbers[p.id]));
  const myName = me ? nameOf(me) : "";

  // shared with the render loop, which outlives renders
  const poseRef = useRef<Pose>(stillPose(step));
  const camRef = useRef<CamMode>("eyes");
  const lookRef = useRef({ yaw: 0, pitch: 0 }); // drag offset on top of the camera's own aim
  const playRef = useRef<Playback | null>(null);
  const sceneRef = useRef<{ apply: () => void; camChanged: () => void; setViewer: (id: string) => void } | null>(null);
  const viewerRef = useRef(viewer);
  const live = useRef({ steps: line, onStep, speed });
  useEffect(() => { live.current = { steps: line, onStep, speed }; });

  useEffect(() => {
    const host = hostRef.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: tier !== "low", powerPreference: "high-performance" });
    /* The tier, lowered by what the GPU says it is (software rendering, an old integrated chip,
       small textures); remembered for this tab, so the next open starts there. */
    const gl = renderer.getContext();
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const gpu = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "");
    const q: Tier = forcedTier() ?? lower(tier, pickTier({ gpu, maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE) }));
    if (q !== tier) capTier(q);
    tierFor(renderer, q);
    renderer.setPixelRatio(pixelRatio(q, devicePixelRatio, host.clientWidth, host.clientHeight));
    renderer.toneMapping = THREE.NeutralToneMapping; // keeps the kits' colours and the white of the ice
    // high: real shadows; below it only the round shadow under each player
    renderer.shadowMap.enabled = q === "high";
    renderer.shadowMap.type = THREE.PCFShadowMap; // the one that honours each light's shadow.radius
    renderer.shadowMap.autoUpdate = false; // only when somebody has moved (apply)
    renderer.setSize(host.clientWidth, host.clientHeight, false);
    host.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const L = sport.length, W = sport.width, MIDY = W / 2;
    const env = (ENVIRONMENTS.find(e => e.id === envId) ?? ENVIRONMENTS[0]).build(scene, renderer, sport, club, t.view3d.board);
    const SPOTS = spots(L, W), spot = SPOTS[envId] ?? SPOTS.hall;
    buildRink(scene, sport);

    /* ---------- players and ball: built once, moved every frame ---------- */
    const players: Player[] = pieces.map((pc, i) => {
      const sk = buildSkater(pc.side === "us" ? KIT_US : KIT_THEM, {
        phase: (i * 2.399) % (Math.PI * 2), holder: false, number: numbers[pc.id],
        // the body model came after the first frame: draw again
        onReady: () => { renderer.shadowMap.needsUpdate = true; dirty = true; },
      });
      scene.add(sk.root);
      return { id: pc.id, sk, t: 0, moved: false, due: true, n: i, heading: NaN, gait: newGait(), gaze: newGaze(), m: { heading: NaN, v: 0, k: 0 }, px: NaN, py: NaN, self: false, tag: pc.label ? positionCode(t, sport, pc.label) : t.editor.opponentCode, label: null, rings: null, chest: new THREE.Vector3() };
    });
    let mates: Player[] = [];
    const drop = (s: THREE.Sprite | null) => { if (s) { scene.remove(s); s.material.map?.dispose(); s.material.dispose(); } };
    /* Whose eyes we see through: only his label, his teammates' labels and rings change,
       so switching viewer keeps the renderer, environment and skaters. */
    const setViewer = (id: string) => {
      viewerRef.current = id;
      const mySide = pieces.find(p => p.id === id)?.side ?? "us";
      for (const p of players) {
        drop(p.label);
        p.rings?.forEach(drop);
        const side = pieces.find(x => x.id === p.id)!.side;
        p.self = p.id === id;
        const mate = !p.self && side === mySide;
        p.label = p.self ? textSprite(p.tag, "#E6007E") : mate ? textSprite(p.tag, side === "us" ? "#0057A8" : "#6B7785") : null;
        p.rings = mate ? [ringSprite("#E6007E", true), ringSprite("#FFC20E", false)] : null;
        if (p.label) scene.add(p.label);
        if (p.rings) scene.add(...p.rings);
      }
      mates = players.filter(p => p.rings);
      snap = true;
      apply();
    };
    const putBall = buildBall(scene);

    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    /* The low tier poses players far from the camera every third frame only. */
    const FAR2 = 30 * 30, low = q === "low";
    let frameNo = 0;
    let dirty = true, hudDirty = true, sight: Record<string, Status> | null = null;
    let tick = 0; // seconds since the last apply() while playing; 0 = a jump (smoothing restarts)

    /** Put everything where the current pose says. */
    const apply = () => {
      const pose = poseRef.current, eyes = camRef.current === "eyes";
      for (const p of players) {
        const q = pose.pos[p.id];
        const root = p.sk.root;
        root.visible = !!q && !(p.self && eyes);
        if (p.label) p.label.visible = !!q && !(p.self && eyes);
        if (!q) continue;
        p.moved ||= Math.abs(root.position.x - q.x) + Math.abs(root.position.z - q.y) > 1e-3;
        root.position.set(q.x, 0, q.y);
        p.heading = smoothHeading(p.heading, q.dir * DEG, tick);
        root.rotation.y = -p.heading;
        p.label?.position.set(q.x, 2.05, q.y);
        p.chest.set(q.x, 1.15, q.y);
        if (p.rings) { p.rings[0].position.copy(p.chest); p.rings[1].position.copy(p.chest); }
        p.sk.setHolder(pose.holder === p.id);
      }
      putBall(pose.ball[0], pose.ball[1], (pose.lift ?? 0) * LOB_TOP);
      // rings for teammates hidden behind someone: only from his eyes
      sight = eyes ? sightlines(pieces, pose.pos, viewerRef.current) : null;
      for (const p of mates) {
        const st = sight?.[p.id];
        p.rings![0].visible = st === "hidden";
        p.rings![1].visible = st === "partial";
      }
      renderer.shadowMap.needsUpdate = true;
      dirty = hudDirty = true;
    };

    /* ---------- camera ---------- */
    const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 400);
    camera.layers.enable(OVERLAY);
    let w = 1, h = 1;
    const look = new THREE.Vector3(), at = new THREE.Vector3(), from = new THREE.Vector3(), corner = new THREE.Vector3();
    let fx = poseRef.current.ball[0], fz = poseRef.current.ball[1], snap = true;
    /* Ovanifrån: attack to the right (upwards on a standing screen), as on the board.
       Find the distance and shift that fit the whole rink between the header and the footer. */
    const TOP_PITCH = -1.25;
    const top = { yaw: 0, d: 120, s: 0 };
    const fitTop = () => {
      const root = host.parentElement;
      const head = root?.querySelector<HTMLElement>(".v3d-top")?.offsetHeight ?? 0;
      const foot = root?.querySelector<HTMLElement>(".v3d-foot")?.offsetHeight ?? 0;
      let hi = 1 - (2 * head) / h, lo = -1 + (2 * foot) / h;
      if (hi - lo < 0.5) { hi = 0.9; lo = -0.9; }
      top.yaw = camera.aspect >= 1 ? -Math.PI / 2 : 0;
      const gx = Math.cos(top.yaw), gz = Math.sin(top.yaw);
      look.set(gx * Math.cos(TOP_PITCH), Math.sin(TOP_PITCH), gz * Math.cos(TOP_PITCH));
      for (let i = 0; i < 12; i++) {
        at.set(L / 2 + gx * top.s, 0, MIDY + gz * top.s);
        camera.position.copy(at).addScaledVector(look, -top.d);
        camera.lookAt(at);
        camera.updateMatrixWorld();
        let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
        for (const [cx, cz] of [[-3, -2], [L + 3, -2], [-3, W + 2], [L + 3, W + 2]]) {
          corner.set(cx, 0, cz).project(camera);
          x0 = Math.min(x0, corner.x); x1 = Math.max(x1, corner.x);
          y0 = Math.min(y0, corner.y); y1 = Math.max(y1, corner.y);
        }
        const scale = Math.max((x1 - x0) / 1.9, (y1 - y0) / (hi - lo)), off = (hi + lo) / 2 - (y0 + y1) / 2;
        top.d *= scale;
        top.s -= (off * top.d * Math.tan((camera.fov * DEG) / 2)) / Math.sin(-TOP_PITCH);
        if (Math.abs(scale - 1) < 0.005 && Math.abs(off) < 0.005) break;
      }
    };
    /* The picture the header and footer leave, in NDC (-1 bottom, 1 top): the eyes keep the
       ball in it, and its marker sits on its bottom edge. */
    let footPx = 0;
    const eyesLens: Eyes & { ball: { bearing: number; pitch: number } } = { tanV: 1, aspect: 1, floor: -1, ceil: 1, ball: { bearing: 0, pitch: 0 } };
    const bands = () => {
      const root = host.parentElement;
      footPx = root?.querySelector<HTMLElement>(".v3d-foot")?.offsetHeight ?? 0;
      const headPx = root?.querySelector<HTMLElement>(".v3d-top")?.offsetHeight ?? 0;
      eyesLens.floor = Math.min(-0.2, -1 + (2 * footPx) / h);
      eyesLens.ceil = Math.max(0.2, 1 - (2 * headPx) / h);
    };
    const lens = () => {
      w = host.clientWidth || 1; h = host.clientHeight || 1;
      renderer.setPixelRatio(pixelRatio(q, devicePixelRatio, w, h));
      renderer.setSize(w, h, false);
      env.resize();
      const aspect = w / h, mode = camRef.current;
      // eyes: ~95° wide where the screen allows it, never taller than 75°; cameras: ~70° / 60°
      const [hor, cap] = mode === "eyes" ? [95, 75] : [70, 60];
      camera.fov = Math.min(cap, (2 * Math.atan(Math.tan((hor * DEG) / 2) / aspect)) / DEG);
      camera.aspect = aspect;
      // a near plane as far out as the mode allows keeps the ice, its mirror and the lines apart
      camera.near = mode === "eyes" ? 0.05 : 0.5;
      camera.far = 400;
      camera.updateProjectionMatrix();
      if (mode === "top") {
        fitTop();
        camera.near = Math.max(1, top.d * 0.4);
        camera.far = top.d * 2 + 100;
        camera.updateProjectionMatrix();
      }
      eyesLens.tanV = Math.tan((camera.fov * DEG) / 2);
      eyesLens.aspect = camera.aspect;
      bands();
      dirty = hudDirty = true;
    };
    let camYaw = 0, camPitch = 0; // the eyes camera's aim this frame
    const place = (dt: number) => {
      const mode = camRef.current, pose = poseRef.current, off = lookRef.current;
      // broadcast cameras follow the ball softly
      const a = snap || still ? 1 : 1 - Math.exp(-dt * 2.2);
      snap = false;
      fx += (pose.ball[0] - fx) * a;
      fz += (pose.ball[1] - fz) * a;
      if (mode === "eyes") {
        const q = pose.pos[viewerRef.current], me = players.find(p => p.self);
        if (q) from.set(q.x, EYE, q.y);
        // his gaze (body heading + head), and the drag on top
        const yaw = (me && q ? me.heading + me.gaze.yaw : 0) + off.yaw;
        const pitch = clamp((me ? me.gaze.pitch : GAZE.rest) + off.pitch, -1.2, 0.6);
        camYaw = yaw; camPitch = pitch;
        look.set(Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch));
        camera.position.copy(from);
        camera.lookAt(at.copy(from).add(look));
      } else {
        let yaw0: number, pitch0: number, d: number;
        if (mode === "top") {
          pitch0 = TOP_PITCH;
          yaw0 = top.yaw;
          d = top.d;
          at.set(L / 2 + Math.cos(top.yaw) * top.s, 0, MIDY + Math.sin(top.yaw) * top.s);
        } else {
          if (mode === "stand") {
            const x = clamp(fx, 14, L - 14);
            from.set(x, spot.stand.y, spot.stand.z);
            at.set(x, 0, lerp(MIDY, fz, 0.3));
          } else {
            from.set(spot.goal.x, spot.goal.y, lerp(MIDY, fz, 0.15));
            at.set(lerp(L * 0.42, fx, 0.5), 0, lerp(MIDY, fz, 0.5));
          }
          const dx = at.x - from.x, dy = at.y - from.y, dz = at.z - from.z, hd = Math.hypot(dx, dz);
          yaw0 = Math.atan2(dz, dx);
          pitch0 = Math.atan2(dy, hd);
          d = Math.hypot(hd, dy);
        }
        // drag swings the camera around the point it looks at
        const yaw = yaw0 + off.yaw, pitch = clamp(pitch0 + off.pitch, -1.45, -0.04);
        look.set(Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch));
        camera.position.copy(at).addScaledVector(look, -d);
        if (spot.box && mode !== "top") {
          const [x0, x1, z0, z1, y1] = spot.box, c = camera.position;
          c.set(clamp(c.x, x0, x1), clamp(c.y, 0.5, y1), clamp(c.z, z0, z1));
        }
        camera.lookAt(at);
      }
      camera.updateMatrixWorld();
    };
    const camChanged = () => {
      // from above: no roof, and the straight-up sky in the mirror would turn the ice blue
      renderer.clippingPlanes = camRef.current === "top" ? TOP_CLIP : NO_CLIP;
      env.reflect(camRef.current !== "top");
      snap = true;
      lens();
      apply();
    };

    /* ---------- the ball outside the picture: a marker on the bottom edge ---------- */
    const cueEl = cueRef.current; // the marker starts hidden, and is hidden again on close
    cueEl?.classList.remove("on");
    let cue: Cue | null = null, cueKey = "";
    const showCue = () => {
      const el = cueEl;
      if (!el) return;
      const pose = poseRef.current, q = pose.pos[viewerRef.current];
      if (camRef.current === "eyes" && q) {
        const bx = pose.ball[0] - q.x, by = pose.ball[1] - q.y;
        cue = ballCue(cue, Math.atan2(by, bx) - camYaw, Math.atan2((pose.lift ?? 0) * LOB_TOP + 0.03 - EYE, Math.hypot(bx, by)), camPitch, eyesLens);
      } else cue = null;
      if (cue) {
        el.style.transform = `translate(${Math.round(w / 2 + cue.x * (w / 2 - 44))}px, 0) translateX(-50%)`;
        el.style.bottom = `${footPx + 8}px`;
      }
      const key = cue ? cue.dir : "";
      if (key === cueKey) return;
      cueKey = key;
      el.classList.toggle("on", !!cue);
      el.setAttribute("aria-hidden", cue ? "false" : "true");
      if (cue) { el.dataset.dir = cue.dir; el.setAttribute("aria-label", t.view3d.ball[cue.dir]); }
    };

    /* ---------- teammates outside the picture: arrows at the screen edge ---------- */
    const proj = new THREE.Vector3();
    let hudKey = "";
    const pushHud = () => {
      const out: Edge[] = [];
      let hidden = 0, partial = 0;
      bands();
      if (camRef.current === "eyes") {
        // arrows stay in the band between the header and the footer
        const pad = 34, root = host.parentElement;
        const y0 = Math.min(h / 2 - 1, (root?.querySelector<HTMLElement>(".v3d-top")?.offsetHeight ?? 0) + 24);
        const y1 = Math.max(h / 2 + 1, h - (root?.querySelector<HTMLElement>(".v3d-foot")?.offsetHeight ?? 0) - 24);
        for (const m of mates) {
          if (!m.sk.root.visible) continue;
          proj.copy(m.chest).project(camera);
          const behind = proj.z > 1;
          let x = proj.x, y = proj.y;
          if (!behind && Math.abs(x) <= 1 && Math.abs(y) <= 1) continue;
          if (behind) { x = -x; y = -y; }
          const ang = Math.atan2(-y * h, x * w); // screen angle, y down
          const cx = w / 2, cy = h / 2, dx = Math.cos(ang), dy = Math.sin(ang);
          const t = Math.min((cx - pad) / Math.abs(dx || 1e-6), ((dy >= 0 ? y1 : y0) - cy) / (dy || 1e-6));
          out.push({ id: m.id, label: m.tag, x: Math.round(cx + dx * t), y: Math.round(cy + dy * t), angle: Math.round(ang / DEG) });
        }
        // keep labels on the same edge from piling up
        out.sort((a, b) => a.y - b.y || a.x - b.x);
        for (let i = 1; i < out.length; i++) {
          const prev = out[i - 1], e = out[i];
          if (Math.abs(prev.x - e.x) < 48 && e.y - prev.y < 48) e.y = prev.y + 48;
        }
        // ...and a pile that ran past the footer moves back up
        for (let i = out.length - 1; i >= 0; i--) {
          const e = out[i], below = out.slice(i + 1).find(o => Math.abs(o.x - e.x) < 48);
          e.y = Math.min(e.y, y1, below ? below.y - 48 : Infinity);
        }
        for (const id in sight) { if (sight[id] === "hidden") hidden++; else if (sight[id] === "partial") partial++; }
      }
      const key = `${hidden},${partial}|` + out.map(e => `${e.id}:${e.x},${e.y},${e.angle}`).join(";");
      if (key !== hudKey) { hudKey = key; setHud({ edges: out, hidden, partial }); }
    };

    /* ---------- playback: advance along the plan, step to step ---------- */
    const advance = (dt: number) => {
      const pl = playRef.current;
      if (!pl || !pl.running) return;
      if (pl.hold > 0) { pl.hold -= dt; return; }
      pl.t += dt * Math.max(0.05, live.current.speed || 1);
      const end = still || pl.t >= pl.plan.T; // reduced motion: straight to the end of the step
      const t = end ? pl.plan.T : pl.t;
      const f = frameAt(pl.plan, t);
      poseRef.current = { pos: f.pos, ball: f.ball, holder: holderAt(pl.plan, t), lift: f.lift, aim: aimAt(pl.plan, t, f) };
      tick = dt;
      apply();
      tick = 0;
      if (!end) return;
      const next = pl.idx + 1, all = live.current.steps;
      live.current.onStep(next);
      if (pl.all && next < all.length - 1) {
        Object.assign(pl, { idx: next, t: 0, plan: planMove(all[next], all[next + 1]), hold: still ? 1.2 : 0.45 });
      } else {
        playRef.current = null;
        setPlaying(false);
      }
    };

    /* ---------- the loop ---------- */
    let drag: { x: number; y: number; yaw: number; pitch: number } | null = null; // see "drag" below
    let lookHold = false; // a still framed by the dev hook below keeps its offset
    const offV = { yaw: 0, pitch: 0 }; // the drag offset's rate while it eases back
    let raf = 0, last = performance.now(), lastHud = -1e9, drew = false;
    const check = new FrameCheck();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      frameNo++;
      const dt = Math.min(0.25, (now - last) / 1000); // a long gap (hidden tab) is not a jump
      last = now;
      advance(dt);
      const pose = poseRef.current, running = !!playRef.current?.running, eyes = camRef.current === "eyes";
      // reduced motion: no strides, and the head is where it ends up at once
      const ease = still ? 10 : dt;
      const ballY = (pose.lift ?? 0) * LOB_TOP + 0.03;
      // heads aim where the pass is going (the passer at his receiver), else at the ball
      const aim = pose.aim, cx = camera.position.x, cz = camera.position.z;
      for (const p of players) {
        const q = pose.pos[p.id];
        if (!q) { p.moved = false; continue; }
        // speed and curvature of his path this frame: they pick strides, crossovers or a stand
        if (running && Number.isFinite(p.px)) measure(p.px, p.py, q.x, q.y, dt, p.m);
        else { p.m.v = p.m.k = 0; p.m.heading = NaN; }
        p.px = q.x; p.py = q.y;
        const legs = stepGait(p.gait, p.m.v, p.m.k, ease);
        // his head to the ball (or where it is going), as far as a neck turns
        const bx = pose.ball[0] - q.x, by = pose.ball[1] - q.y, d = Math.hypot(bx, by);
        const ballBearing = d > 0.3 ? angleDiff(Math.atan2(by, bx), p.heading) : 0, ballPitch = Math.atan2(ballY - EYE, d);
        const to = aim ? (aim.passer === p.id && aim.look ? aim.look : aim.at) : null;
        let bearing = ballBearing, pitch = ballPitch;
        if (to) {
          const ax = to.x - q.x, ay = to.y - q.y, ad = Math.hypot(ax, ay);
          bearing = ad > 0.3 ? angleDiff(Math.atan2(ay, ax), p.heading) : 0;
          pitch = Math.atan2(to.z + 0.03 - EYE, ad);
        }
        let lens: Eyes | undefined;
        if (p.self && eyes) { lens = eyesLens; eyesLens.ball.bearing = ballBearing; eyesLens.ball.pitch = ballPitch; }
        const head = stepGaze(p.gaze, bearing, pitch, ease, lens);
        if (head && p.self && eyes) dirty = true;
        // low tier: far players are posed every third frame
        p.due ||= p.moved || legs || head;
        const skip = low && ((q.x - cx) ** 2 + (q.y - cz) ** 2 > FAR2 && (frameNo + p.n) % 3 !== 0);
        if (p.due && p.sk.root.visible && !skip) {
          p.due = false;
          if (!still) p.t += dt * (1 - p.gait.w.ready) * clamp(0.9 + 0.2 * p.gait.v, 1.2, 2.6);
          p.sk.update(p.t, p.gait, p.gaze);
          renderer.shadowMap.needsUpdate = true;
          dirty = true;
        }
        p.moved = false;
      }
      // eyes: a released drag eases back to his own gaze
      const off = lookRef.current;
      if (eyes && !drag && !lookHold && (off.yaw || off.pitch)) {
        [off.yaw, offV.yaw] = damp(off.yaw, offV.yaw, 0, GAZE.smooth * 2, ease);
        [off.pitch, offV.pitch] = damp(off.pitch, offV.pitch, 0, GAZE.smooth * 2, ease);
        if (Math.abs(off.yaw) + Math.abs(off.pitch) < 1e-3) { off.yaw = off.pitch = offV.yaw = offV.pitch = 0; }
        dirty = hudDirty = true;
      }
      if (!dirty) { drew = false; return; }
      place(dt);
      if (hudDirty && now - lastHud >= 100) { hudDirty = false; lastHud = now; pushHud(); } // ≤ 10 Hz
      renderer.render(scene, camera);
      showCue();
      // frames too slow (after a warm-up): one tier down, for the rest of this tab
      if (drew && check.add(dt * 1000) && q !== "low" && !forcedTier()) { capTier(below(q)); setTier(below(q)); }
      drew = true;
      // Finish easing the broadcast camera after playback stops.
      dirty = (camRef.current === "stand" || camRef.current === "goal") &&
        Math.abs(poseRef.current.ball[0] - fx) + Math.abs(poseRef.current.ball[1] - fz) > 0.01;
    };
    // a pending hud update still has to land when nothing else moves
    const hudTimer = setInterval(() => { if (hudDirty) dirty = true; }, 120);
    setViewer(viewerRef.current);
    camChanged();
    raf = requestAnimationFrame(frame);
    sceneRef.current = { apply, camChanged, setViewer };
    // local development only: lets a script frame a still (the start page's 3D picture is made this way)
    if (process.env.NODE_ENV !== "production") {
      (window as unknown as Record<string, unknown>).__lovtac3d = {
        look: (yaw: number, pitch: number) => { Object.assign(lookRef.current, { yaw, pitch }); lookHold = true; dirty = true; },
        info: () => ({ ...renderer.info.render, ...renderer.info.memory, programs: renderer.info.programs?.length ?? 0, tier: q }),
        scene,
        labels: (on: boolean) => { if (on) camera.layers.enable(OVERLAY); else camera.layers.disable(OVERLAY); dirty = true; },
      };
    }

    /* ---------- drag: turn the head, or swing the camera ---------- */
    const el = renderer.domElement;
    el.style.touchAction = "none";
    const down = (e: PointerEvent) => {
      const o = lookRef.current;
      drag = { x: e.clientX, y: e.clientY, yaw: o.yaw, pitch: o.pitch };
      lookHold = false;
      offV.yaw = offV.pitch = 0;
      el.setPointerCapture?.(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      const o = lookRef.current, dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (camRef.current === "eyes") {
        // on top of his own gaze; let go and it eases back (the loop)
        const kk = (camera.fov * DEG) / h;
        o.yaw = drag.yaw - dx * kk;
        o.pitch = clamp(drag.pitch + dy * kk, -1.08, 0.72);
      } else {
        const kk = Math.PI / Math.max(w, h);
        o.yaw = drag.yaw + dx * kk;
        o.pitch = clamp(drag.pitch - dy * kk, -1.5, 1.5);
      }
      dirty = hudDirty = true;
    };
    const up = () => { drag = null; };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    const ro = new ResizeObserver(lens);
    ro.observe(host);

    /* A lost graphics context (the GPU reset, or the browser took it back) stops the loop;
       when it comes back the scene is built again, a tier lower. */
    const onLost = (e: Event) => { e.preventDefault(); cancelAnimationFrame(raf); setLost(true); };
    const onRestored = () => { if (q !== "low" && !forcedTier()) { capTier(below(q)); setTier(below(q)); } setLost(false); setGen(g => g + 1); };
    el.addEventListener("webglcontextlost", onLost);
    el.addEventListener("webglcontextrestored", onRestored);

    return () => {
      cancelAnimationFrame(raf);
      clearInterval(hudTimer);
      ro.disconnect();
      sceneRef.current = null;
      delete (window as unknown as Record<string, unknown>).__lovtac3d;
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("webglcontextlost", onLost);
      el.removeEventListener("webglcontextrestored", onRestored);
      scene.traverse(o => {
        const m = o as THREE.Mesh;
        (o as THREE.DirectionalLight).shadow?.dispose(); // its shadow map: the renderer does not own it
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach(x => { (x as THREE.SpriteMaterial).map?.dispose(); x.dispose(); });
      });
      env.mirror.dispose();
      env.dispose?.();
      renderer.dispose();
      /* Give the context back now: without this each open (and each remount in development)
         kept its drawing buffers on the GPU until garbage collection, ~100 MB a time. */
      renderer.forceContextLoss();
      cueEl?.classList.remove("on");
      el.remove();
    };
  }, [pieces, envId, sport, t, club, numbers, tier, gen]); // not viewer: switching perspective updates the scene in place (below)

  useEffect(() => {
    if (viewerRef.current !== viewer) sceneRef.current?.setViewer(viewer);
  }, [viewer]);

  // a new step from outside (arrows, the editor): jump there, unless we are playing into it
  useEffect(() => {
    if (playRef.current?.running) return;
    playRef.current = null;
    poseRef.current = stillPose(step);
    sceneRef.current?.apply();
  }, [step]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);

  const pickCam = (m: CamMode) => {
    setCam(m);
    camRef.current = m;
    lookRef.current = { yaw: 0, pitch: 0 };
    sceneRef.current?.camChanged();
  };

  /** Play the current step to the next one, or the whole line from the start; resumes a paused run. */
  const begin = (all: boolean) => {
    const p = playRef.current;
    if (p && !p.running && (all ? p.all : p.idx === k)) {
      p.running = true;
      p.all = all;
      setPlaying(true);
      return;
    }
    const from = all ? 0 : k;
    if (from >= line.length - 1) return;
    playRef.current = { idx: from, t: 0, plan: planMove(line[from], line[from + 1]), all, hold: all ? 0.3 : 0, running: true };
    if (from !== k) {
      poseRef.current = stillPose(line[from]);
      sceneRef.current?.apply();
      onStep(from);
    }
    setPlaying(true);
  };
  const pause = () => {
    if (playRef.current) playRef.current.running = false;
    setPlaying(false);
  };
  const go = (i: number) => {
    playRef.current = null;
    setPlaying(false);
    onStep(i);
  };

  const eyes = cam === "eyes";
  const canStep = k < line.length - 1;

  return (
    <div className="v3d" role="dialog" aria-modal="true" aria-label={t.view3d.dialog(myName)}>
      <div className="v3d-canvas" ref={hostRef} />
      {/* the ball out of the picture: placed and labelled by the render loop */}
      <div className="v3d-ball" ref={cueRef} role="img" aria-hidden="true">
        <i className="v3d-ball-dot" />
        <i className="v3d-ball-chev" />
      </div>
      {lost && <p className="v3d-lost" role="status">{t.view3d.lost}</p>}
      {eyes && hud.edges.map(e => (
        <div key={e.id} className="v3d-edge" style={{ left: e.x, top: e.y }}>
          <span className="v3d-arrow" style={{ transform: `rotate(${e.angle}deg)` }}>➤</span>
          <span className="v3d-edge-lbl">{e.label}</span>
        </div>
      ))}
      <header className="v3d-top">
        <div className="title">
          <span className="kicker"><b>{t.view3d.kicker(k + 1, count)}</b>{step.text}</span>
          <h1>{eyes ? t.view3d.sees : t.view3d.follows} {myName}</h1>
          {onViewer && (
            <label className="v3d-who">
              <span>{t.view3d.switchView}</span>
              <select value={viewer} onChange={e => onViewer(e.target.value)}>
                <optgroup label={t.view3d.ourTeam}>
                  {ours.map(p => <option key={p.id} value={p.id}>{p.label ? `${positionCode(t, sport, p.label)} · ${nameOf(p)}` : nameOf(p)}</option>)}
                </optgroup>
                {theirs.length > 0 && (
                  <optgroup label={t.view3d.opponents}>
                    {theirs.map(p => <option key={p.id} value={p.id}>{nameOf(p)}</option>)}
                  </optgroup>
                )}
              </select>
            </label>
          )}
        </div>
        <div className="v3d-side">
          <button className="btn ghost" type="button" onClick={onClose}>{t.common.close}</button>
          <div className="seg v3d-env" role="group" aria-label={t.view3d.environment}>
            {ENVIRONMENTS.map(e => (
              <button key={e.id} type="button" aria-pressed={envId === e.id} title={t.view3d.envs[e.id].name} onClick={() => pickEnv(e.id)}>{t.view3d.envs[e.id].label}</button>
            ))}
          </div>
        </div>
      </header>
      <footer className="v3d-foot">
        <div className="seg v3d-cam" role="group" aria-label={t.view3d.camera}>
          {CAMS.map(c => (
            <button key={c} type="button" aria-pressed={cam === c} onClick={() => pickCam(c)}>{t.view3d.cams[c].label}</button>
          ))}
        </div>
        <div className="v3d-play">
          <button className="btn ghost icon-only v3d-arr" type="button" onClick={() => go(k - 1)} disabled={k === 0} aria-label={t.common.prevStep}><Icon name="left" /></button>
          <button className="btn" type="button" onClick={() => (playing ? pause() : begin(false))} disabled={!playing && !canStep}>
            {playing ? t.common.pause : t.common.playStep}
          </button>
          <button className="btn ghost" type="button" onClick={() => begin(true)} disabled={playing || line.length < 2}>{t.common.playAll}</button>
          <button className="btn ghost icon-only v3d-arr" type="button" onClick={() => go(k + 1)} disabled={k >= count - 1} aria-label={t.common.nextStep}><Icon name="right" /></button>
        </div>
        <p className="v3d-info">
          {t.view3d.cams[cam].hint}
          {eyes && hud.hidden > 0 && <> <i className="dot hidden" /> {t.view3d.hidden(hud.hidden)}</>}
          {eyes && hud.partial > 0 && <> <i className="dot partial" /> {t.view3d.partial(hud.partial)}</>}
        </p>
      </footer>
    </div>
  );
}

