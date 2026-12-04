/* Pieces every environment shares: canvas textures, instanced beams, the ice with
   its mirror, the light that throws shadows, the bandy sarg, corner flags, board rings, a painted sky and
   low-poly trees. Units are metres; x along the rink, z across it, y up. */
import * as THREE from "three";
import { Reflector } from "three/addons/objects/Reflector.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Sport } from "@/lib/sports";
import type { Tier } from "@/lib/quality";

/** The words on the scoreboards, in the viewer's language. */
export interface BoardWords { home: string; away: string; half: (n: number) => string }

export interface Env {
  mirror: Reflector;
  /** Turn the ice's mirror picture on or off (off from straight above). */
  reflect: (on: boolean) => void;
  /** The canvas changed size (window, rotation): fit the mirror picture to it. */
  resize: () => void;
  dispose?: () => void;
}

/** The surface the environment is built around (x 0–length, z 0–width). */
export type Surface = Pick<Sport, "length" | "width" | "surface">;

export const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Small seeded PRNG so layouts (trees, crowd) look the same every time. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, repeat?: [number, number]) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  t.anisotropy = 4;
  return t;
}

/** Text in bold Barlow Condensed, shrunk until it fits `max` pixels (team names can be long). */
export function fitText(g: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, max: number) {
  let s = size;
  do { g.font = `bold ${s}px 'Barlow Condensed', 'Arial Narrow', sans-serif`; s -= 2; } while (s > 12 && g.measureText(text).width > max);
  g.fillText(text, x, y);
}

export function boardTex(text: string, bg: string, fg: string) {
  return canvasTex(512, 96, g => {
    g.fillStyle = bg; g.fillRect(0, 0, 512, 96);
    g.fillStyle = fg;
    g.textAlign = "center"; g.textBaseline = "middle";
    fitText(g, text, 256, 52, 54, 480);
  });
}

/* What the boards and the scoreboard say: the team's name (settings.team_name) where it is
   known, else neutral words. Never another club's name. */
export const clubWord = (club: string | null | undefined) => (club?.trim() ? club.trim().toLocaleUpperCase("sv") : null);

export function boardTexts(club: string | null | undefined): [string, string, string][] {
  const c = clubWord(club);
  return [
    [c ?? "LOVTAC", "#0057A8", "#FFC20E"], ["BANDY", "#ffffff", "#D32F2F"], [c ? `HEJA ${c}` : "VINTERBANDY", "#FFC20E", "#0F1B2A"],
    ["UPPSPEL", "#0F1B2A", "#ffffff"], ["ISHALLEN", "#ffffff", "#0057A8"], [c ?? "BANDY", "#D32F2F", "#ffffff"],
  ];
}

/** Thin beams as one instanced mesh: cheap even with a couple of thousand. */
export class Beams {
  private list: [THREE.Vector3, THREE.Vector3, number][] = [];
  add(a: THREE.Vector3, b: THREE.Vector3, r = 0.06) { this.list.push([a, b, r]); }
  mesh(mat: THREE.Material) {
    const geo = new THREE.CylinderGeometry(1, 1, 1, 6);
    const m = new THREE.InstancedMesh(geo, mat, this.list.length);
    const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion(), mtx = new THREE.Matrix4();
    this.list.forEach(([a, b, r], i) => {
      const d = b.clone().sub(a), len = d.length();
      q.setFromUnitVectors(up, d.normalize());
      mtx.compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(r, len, r));
      m.setMatrixAt(i, mtx);
    });
    return m;
  }
}

/** Give a geometry one flat vertex colour, moved into place, ready to merge. */
export function paint(geo: THREE.BufferGeometry, color: THREE.ColorRepresentation, mtx?: THREE.Matrix4) {
  if (mtx) geo.applyMatrix4(mtx);
  const c = new THREE.Color(color), n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  geo.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return geo;
}

/** Merge painted geometries into one (one draw call). Mixed indexed and
    non-indexed shapes (polyhedra) are all flattened to non-indexed first. */
export function merge(list: THREE.BufferGeometry[]) {
  const flat = list.map(g => (g.index ? g.toNonIndexed() : g));
  const out = mergeGeometries(flat, false)!;
  new Set([...list, ...flat]).forEach(g => g.dispose());
  return out;
}

export const at = (x: number, y: number, z: number, ry = 0, rx = 0, rz = 0) =>
  new THREE.Matrix4().compose(v3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), v3(1, 1, 1));

/* ---------- ice ----------
   One lit sheet with skate marks. What it mirrors comes from a planar reflection that is
   drawn small and smeared towards the viewer, and it follows the angle like real ice:
   almost nothing straight down at your own skates, a lot far away along the surface. */
function iceTex() {
  const S = 1024;
  return canvasTex(S, S, g => {
    g.fillStyle = "#f3f6f8"; g.fillRect(0, 0, S, S);
    const r = rng(31);
    // every mark is drawn again one tile over, so the texture repeats without a seam
    const wrap = (draw: () => void) => {
      for (const [ox, oy] of [[0, 0], [-S, 0], [0, -S], [-S, -S]]) { g.save(); g.translate(ox, oy); draw(); g.restore(); }
    };
    // cloudy patches: where the ice was flooded thicker or the snow dust lies
    for (let i = 0; i < 46; i++) {
      const x = r() * S, y = r() * S, rad = 90 + r() * 260, dark = r() < 0.5, a = 0.05 + r() * 0.07;
      wrap(() => {
        const grd = g.createRadialGradient(x, y, 0, x, y, rad);
        grd.addColorStop(0, dark ? `rgba(196,210,222,${a})` : `rgba(255,255,255,${a * 1.6})`);
        grd.addColorStop(1, dark ? "rgba(196,210,222,0)" : "rgba(255,255,255,0)");
        g.fillStyle = grd; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
      });
    }
    // skate marks: long shallow arcs, mostly pale, a few cut deeper
    g.lineCap = "round";
    for (let i = 0; i < 900; i++) {
      const x = r() * S, y = r() * S, rad = 150 + r() * 1200, a0 = r() * Math.PI * 2, len = (50 + r() * 300) / rad;
      const deep = r() < 0.16, alpha = r(), wide = r();
      wrap(() => {
        g.strokeStyle = deep ? `rgba(160,178,194,${0.06 + alpha * 0.08})` : `rgba(255,255,255,${0.12 + alpha * 0.3})`;
        g.lineWidth = deep ? 1 : 0.7 + wide * 0.9;
        g.beginPath(); g.arc(x - Math.cos(a0) * rad, y - Math.sin(a0) * rad, rad, a0, a0 + len); g.stroke();
      });
    }
  }, [1, 1]);
}

/** The view's quality tier (lib/quality), set once per renderer before the scene is built. */
const tiers = new WeakMap<THREE.WebGLRenderer, Tier>();
export const setTier = (renderer: THREE.WebGLRenderer, tier: Tier) => { tiers.set(renderer, tier); };
export const tierOf = (renderer: THREE.WebGLRenderer): Tier => tiers.get(renderer) ?? (renderer.shadowMap.enabled ? "high" : "medium");
/** Below the high tier (phones, tablets, modest computers): no shadow maps, a smaller mirror. */
export const isLite = (renderer: THREE.WebGLRenderer) => tierOf(renderer) !== "high";

export function addIce(scene: THREE.Scene, renderer: THREE.WebGLRenderer, x0: number, x1: number, z0: number, z1: number,
  { color = 0xf4f8fb, reflect = 0.8, streak = 1, roughness = 0.32, tile = 9 } = {}) {
  // the mirror is smeared anyway, so it can be small; the low tier has none (a token target)
  const none = tierOf(renderer) === "low", k = isLite(renderer) ? 0.34 : 0.5;
  const size = new THREE.Vector2();
  const fit = () => none ? size.set(4, 4) : renderer.getDrawingBufferSize(size).set(Math.max(192, Math.round(size.x * k)), Math.max(192, Math.round(size.y * k)));
  fit();
  const geo = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
  const mirror = new Reflector(geo, {
    textureWidth: size.x, textureHeight: size.y, multisample: 0,
  });
  // the Reflector itself draws nothing: it only keeps its picture fresh for the sheet below
  const own = mirror.material as THREE.ShaderMaterial;
  own.colorWrite = false; own.depthWrite = false;
  mirror.renderOrder = -2;
  const target = mirror.getRenderTarget();
  target.texture.generateMipmaps = true;
  target.texture.minFilter = THREE.LinearMipmapLinearFilter;
  mirror.rotation.x = -Math.PI / 2;
  mirror.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
  scene.add(mirror);

  const map = iceTex();
  map.repeat.set((x1 - x0) / tile, (z1 - z0) / tile);
  map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const on = { value: 1 };
  const mat = new THREE.MeshStandardMaterial({ color, map, roughness, metalness: 0 });
  const taps = none ? 1 : isLite(renderer) ? 3 : 6; // samples along the smear
  mat.onBeforeCompile = sh => {
    sh.uniforms.tMirror = { value: target.texture };
    sh.uniforms.mirrorMatrix = own.uniforms.textureMatrix; // the Reflector updates it in place
    sh.uniforms.uMirror = on;
    sh.uniforms.uReflect = { value: reflect };
    sh.uniforms.uStreak = { value: 0.054 * streak };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nuniform mat4 mirrorMatrix;\nvarying vec4 vMirror;\nvarying vec3 vIceWorld;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvMirror = mirrorMatrix * vec4(position, 1.0);\nvIceWorld = (modelMatrix * vec4(position, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\n#define ICE_TAPS ${taps}\nuniform sampler2D tMirror;\nuniform float uMirror;\nuniform float uReflect;\nuniform float uStreak;\nvarying vec4 vMirror;\nvarying vec3 vIceWorld;`)
      // a second, much larger copy of the marks hides the tiling
      .replace("#include <map_fragment>", "#include <map_fragment>\nfloat iceWide = texture2D(map, vMapUv.yx * 0.173 + 0.31).g;\ndiffuseColor.rgb *= 0.9 + 0.1 * iceWide;")
      .replace("#include <opaque_fragment>", `{
        vec3 iceV = normalize(cameraPosition - vIceWorld);
        float fres = 0.025 + 0.975 * pow(1.0 - clamp(iceV.y, 0.0, 1.0), 5.0);
        vec2 muv = vMirror.xy / vMirror.w;
        float mark = texture2D(map, vMapUv).g - 0.92;
        muv.x += mark * 0.05;
        vec3 refl = vec3(0.0);
        // smeared towards the viewer; each pixel starts at its own offset, so thin lamps do not turn into rows of copies
        float jit = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        for (int i = 0; i < ICE_TAPS; i++) refl += texture2D(tMirror, muv + vec2(0.0, (float(i) + jit) / float(ICE_TAPS) - 0.35) * uStreak, 2.2).rgb;
        outgoingLight = mix(outgoingLight, refl / float(ICE_TAPS), clamp(fres * uReflect * (1.0 - mark * 2.0), 0.0, 0.92) * uMirror);
      }
      #include <opaque_fragment>`);
  };
  const ice = new THREE.Mesh(geo, mat);
  ice.rotation.x = -Math.PI / 2;
  ice.position.set((x0 + x1) / 2, 0.002, (z0 + z1) / 2);
  ice.receiveShadow = true;
  scene.add(ice);
  return {
    mirror,
    reflect: (yes: boolean) => { mirror.visible = yes && !none; on.value = yes && !none ? 1 : 0; },
    resize: () => { fit(); target.setSize(size.x, size.y); }, // no-op when the size is the same
  };
}

/* ---------- light with shadows: the sun, or the hall's lamps as one light from above ---------- */
/** A directional light from `dir` (towards the light). Where shadow maps are on, the players'
    shadows fall on the ice; the map is fitted to the surface so no texel is wasted.
    `soft` blurs the edge, `depth` is how dark the shadow gets. */
export function addKeyLight(scene: THREE.Scene, renderer: THREE.WebGLRenderer, dir: THREE.Vector3, { length: L, width: W }: Surface,
  color: THREE.ColorRepresentation, intensity: number, { soft = 1.5, depth = 1 } = {}) {
  const light = new THREE.DirectionalLight(color, intensity);
  const mid = v3(L / 2, 0, W / 2);
  light.position.copy(dir).normalize().multiplyScalar(160).add(mid);
  light.target.position.copy(mid);
  scene.add(light, light.target);
  if (!isLite(renderer)) {
    light.castShadow = true;
    // the surface's box (people are under 2.4 m) seen from the light
    const inv = new THREE.Matrix4().lookAt(light.position, mid, v3(0, 1, 0)).setPosition(light.position).invert();
    const box = new THREE.Box3(), p = new THREE.Vector3();
    for (const x of [-3, L + 3]) for (const y of [0, 2.4]) for (const z of [-3, W + 3]) box.expandByPoint(p.set(x, y, z).applyMatrix4(inv));
    const cam = light.shadow.camera;
    cam.left = box.min.x; cam.right = box.max.x; cam.bottom = box.min.y; cam.top = box.max.y;
    cam.near = Math.max(1, -box.max.z - 5); cam.far = -box.min.z + 5;
    cam.updateProjectionMatrix();
    light.shadow.mapSize.set(2048, 2048);
    light.shadow.radius = soft;       // in texels of the map (about 5 cm each); needs PCFShadowMap
    light.shadow.intensity = depth;   // below 1: other lamps fill the shadow in
    light.shadow.bias = -0.0004;
    light.shadow.normalBias = 0.02;
  }
  return light;
}

/* ---------- the bandy sarg along the long sides: low boards in sections, standing on feet ----------
   About 4 m sections, 15 cm high, ending `gap` m short of the corners; none behind the goals.
   The sections at the middle of the benches' side (z = 0) are red: the players' entrance. */
export function addSarg(scene: THREE.Scene, { length: L, width: W, surface: { sarg } }: Surface) {
  if (!sarg) return;
  // whole sections from each corner gap to the middle line, so the entrance is centred on a joint
  const half = L / 2 - sarg.gap, nh = Math.max(1, Math.round(half / 4)), len = half / nh, n = nh * 2;
  const red = Math.min(nh, Math.round(sarg.entrance / 2 / len));
  const board = new THREE.InstancedMesh(new THREE.BoxGeometry(len - 0.04, 0.15, 0.035), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55 }), n * 2);
  const rim = new THREE.InstancedMesh(new THREE.BoxGeometry(len - 0.04, 0.025, 0.05), new THREE.MeshStandardMaterial({ color: 0x23282e, roughness: 0.8 }), n * 2);
  const foot = new THREE.InstancedMesh(new THREE.BoxGeometry(0.05, 0.03, 0.34), new THREE.MeshStandardMaterial({ color: 0x4a4f55, roughness: 0.7 }), (n + 1) * 2);
  const white = new THREE.Color(0xe9edf1), entrance = new THREE.Color(0xc8281e);
  let b = 0, f = 0;
  for (const [z, tilt] of [[-0.16, 0.12], [W + 0.16, -0.12]]) {
    for (let i = 0; i < n; i++) {
      const x = sarg.gap + (i + 0.5) * len;
      board.setColorAt(b, z < 0 && Math.abs(i + 0.5 - nh) < red ? entrance : white);
      rim.setMatrixAt(b, at(x, 0.085 + 0.075 * Math.cos(tilt), z + 0.075 * Math.sin(tilt), 0, tilt)); // rubber edge on top
      board.setMatrixAt(b++, at(x, 0.085, z, 0, tilt));
    }
    const out = z < 0 ? -1 : 1; // the feet reach away from the ice, behind the board
    for (let i = 0; i <= n; i++) foot.setMatrixAt(f++, at(sarg.gap + i * len, 0.015, z + out * 0.12));
  }
  board.castShadow = true;
  scene.add(board, rim, foot);
}

/* ---------- corner flags ---------- */
export function addCornerFlags(scene: THREE.Scene, { length: L, width: W }: Surface) {
  const pole = new THREE.MeshStandardMaterial({ color: 0xf2f2f2 });
  const red = new THREE.MeshStandardMaterial({ color: 0xd32f2f });
  const flagMat = new THREE.MeshStandardMaterial({ map: canvasTex(64, 48, g => {
    g.fillStyle = "#1f3f9a"; g.fillRect(0, 0, 64, 48);
    g.fillStyle = "#FFC20E"; g.beginPath(); g.moveTo(64, 0); g.lineTo(64, 48); g.lineTo(0, 48); g.fill();
  }), side: THREE.DoubleSide });
  for (const [x, z] of [[0, 0], [L, 0], [0, W], [L, W]]) {
    const g = new THREE.Group();
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.4, 8), pole);
    p.position.y = 0.7;
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.06, 0.08), red);
    const base2 = base.clone(); base2.rotation.y = Math.PI / 2;
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.3), flagMat);
    flag.position.set(0.2, 1.25, 0);
    g.add(p, base, base2, flag);
    p.castShadow = flag.castShadow = true;
    g.position.set(x, 0, z);
    scene.add(g);
  }
}

/* ---------- a ring of board panels around a rectangle, text facing the ice ---------- */
export function addBoardRing(scene: THREE.Scene, x0: number, x1: number, z0: number, z1: number,
  { height = 1.1, texts = boardTexts(null), frame, rail = true, panel = 6 }: {
    height?: number; texts?: [string, string, string][]; frame: THREE.Material; rail?: boolean; panel?: number;
  }) {
  const boards = texts.map(([t, b, f]) => new THREE.MeshStandardMaterial({ map: boardTex(t, b, f), roughness: 0.6 }));
  let n = 0;
  const side = (a: THREE.Vector3, b: THREE.Vector3) => {
    const len = a.distanceTo(b), segs = Math.round(len / panel);
    const dir = b.clone().sub(a).normalize();
    for (let i = 0; i < segs; i++) {
      const p = a.clone().add(dir.clone().multiplyScalar((len * (i + 0.5)) / segs));
      const m = new THREE.Mesh(new THREE.BoxGeometry(len / segs - 0.05, height, 0.12), [frame, frame, frame, frame, boards[n++ % boards.length], boards[n % boards.length]]);
      m.position.set(p.x, height / 2, p.z);
      m.rotation.y = -Math.atan2(dir.z, dir.x);
      scene.add(m);
    }
    if (rail) {
      const r = new THREE.Mesh(new THREE.BoxGeometry(len, 0.08, 0.25), frame);
      r.position.set((a.x + b.x) / 2, height + 0.04, (a.z + b.z) / 2);
      r.rotation.y = -Math.atan2(dir.z, dir.x);
      scene.add(r);
    }
  };
  side(v3(x0, 0, z0), v3(x1, 0, z0));
  side(v3(x1, 0, z1), v3(x0, 0, z1));
  side(v3(x0, 0, z1), v3(x0, 0, z0));
  side(v3(x1, 0, z0), v3(x1, 0, z1));
}

/* ---------- sky: a painted panorama with a low sun, plus matching sunlight ---------- */
/** Direction towards the sun from compass-free angles: azimuth in the x–z plane
    (0 = +x, π/2 = +z) and elevation above the horizon, both in degrees. */
export function sunDir(azimuth: number, elevation: number) {
  const a = (azimuth * Math.PI) / 180, e = (elevation * Math.PI) / 180;
  return v3(Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e));
}

export function addSky(scene: THREE.Scene, renderer: THREE.WebGLRenderer, sun: THREE.Vector3, surf: Surface) {
  const Wd = 2048, H = 1024;
  const tex = canvasTex(Wd, H, g => {
    // zenith to horizon: deep winter blue fading to a pale, slightly warm haze
    const sky = g.createLinearGradient(0, 0, 0, H / 2);
    sky.addColorStop(0, "#1d5fae");
    sky.addColorStop(0.55, "#4f92d6");
    sky.addColorStop(0.86, "#a9cdee");
    sky.addColorStop(1, "#e4eef5");
    g.fillStyle = sky; g.fillRect(0, 0, Wd, H / 2);
    g.fillStyle = "#e9eef2"; g.fillRect(0, H / 2, Wd, H / 2); // below the horizon (hidden by snow)
    // thin high cloud: long faint streaks, thicker towards the horizon
    const r = rng(17);
    for (let i = 0; i < 70; i++) {
      const x = r() * Wd, y = H * (0.2 + 0.27 * Math.sqrt(r())), w = 120 + r() * 380, h = 5 + r() * 16, a = 0.04 + r() * 0.1, turn = (r() - 0.5) * 0.08;
      for (const dx of [-Wd, 0, Wd]) {
        g.save();
        g.translate(x + dx, y); g.rotate(turn); g.scale(w / h, 1);
        const c = g.createRadialGradient(0, 0, 0, 0, 0, h);
        c.addColorStop(0, `rgba(255,255,255,${a})`); c.addColorStop(1, "rgba(255,255,255,0)");
        g.fillStyle = c; g.fillRect(-h, -h, h * 2, h * 2);
        g.restore();
      }
    }
    // the sun: equirectangular position of the direction
    const u = (Math.atan2(sun.z, sun.x) / (2 * Math.PI) + 0.5) * Wd;
    const vv = (0.5 - Math.asin(sun.y) / Math.PI) * H;
    for (const dx of [-Wd, 0, Wd]) {
      const glow = g.createRadialGradient(u + dx, vv, 0, u + dx, vv, 260);
      glow.addColorStop(0, "rgba(255,250,235,0.95)");
      glow.addColorStop(0.06, "rgba(255,246,220,0.8)");
      glow.addColorStop(0.25, "rgba(255,236,200,0.28)");
      glow.addColorStop(1, "rgba(255,236,200,0)");
      g.fillStyle = glow; g.fillRect(u + dx - 260, vv - 260, 520, 520);
      g.fillStyle = "#fffdf6"; g.beginPath(); g.arc(u + dx, vv, 11, 0, Math.PI * 2); g.fill();
    }
  });
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.anisotropy = 1;
  scene.background = tex;

  // low winter sun: warm and strong, with the blue of the sky filling the shadows
  addKeyLight(scene, renderer, sun, surf, 0xffe9c8, 4.2, { soft: 1.3 });
  scene.add(new THREE.HemisphereLight(0xb4d0f7, 0xe9f0f6, 2.0));
  return () => tex.dispose();
}

/** Plain snow ground well beyond everything, just under the ice. */
export function addSnowGround(scene: THREE.Scene, { length: L, width: W }: Surface, size = 900) {
  const tex = canvasTex(128, 128, g => {
    g.fillStyle = "#f3f6f9"; g.fillRect(0, 0, 128, 128);
    const r = rng(7);
    for (let i = 0; i < 900; i++) {
      const s = 225 + Math.floor(r() * 30);
      g.fillStyle = `rgb(${s},${s + 6},${Math.min(255, s + 14)})`;
      g.fillRect(r() * 128, r() * 128, 2, 2);
    }
  }, [size / 6, size / 6]);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshLambertMaterial({ map: tex }));
  m.rotation.x = -Math.PI / 2;
  m.position.set(L / 2, -0.08, W / 2);
  scene.add(m);
}

/* ---------- trees: spruces and pines, two instanced meshes ---------- */
function spruceGeo() {
  const trunk = paint(new THREE.CylinderGeometry(0.18, 0.25, 2, 5), 0x4a3424, at(0, 1, 0));
  const tiers = [[2.6, 5.2, 3.2], [2.0, 4.4, 5.4], [1.3, 3.6, 7.4], [0.7, 2.6, 9.2]].map(([r, h, y], i) =>
    paint(new THREE.ConeGeometry(r, h, 7), i % 2 ? 0x2c4a32 : 0x274430, at(0, y, 0, i * 0.4)));
  // a little snow on the lowest branches' tips
  const snow = paint(new THREE.ConeGeometry(0.45, 0.9, 7), 0xf2f6fa, at(0, 10.3, 0));
  return merge([trunk, ...tiers, snow]);
}
function pineGeo() {
  const trunk = paint(new THREE.CylinderGeometry(0.16, 0.26, 10, 5), 0x9a5a34, at(0, 5, 0));
  const crown1 = paint(new THREE.DodecahedronGeometry(2.4, 0), 0x3b5530, new THREE.Matrix4().compose(v3(0, 11, 0), new THREE.Quaternion(), v3(1.2, 0.6, 1)));
  const crown2 = paint(new THREE.DodecahedronGeometry(1.8, 0), 0x435d34, new THREE.Matrix4().compose(v3(0.9, 12.3, 0.4), new THREE.Quaternion(), v3(1, 0.55, 1.1)));
  return merge([trunk, crown1, crown2]);
}

/** Trees at the given spots ([x, z, scale]); about two in three are spruces. */
export function addTrees(scene: THREE.Scene, spots: [number, number, number][], seed = 1) {
  const r = rng(seed);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const kinds = [spruceGeo(), pineGeo()];
  const groups: [number, number, number, number][][] = [[], []];
  for (const [x, z, s] of spots) groups[r() < 0.68 ? 0 : 1].push([x, z, s, r()]);
  const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color();
  kinds.forEach((geo, k) => {
    const list = groups[k];
    if (!list.length) { geo.dispose(); return; }
    const m = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach(([x, z, s, t], i) => {
      q.setFromAxisAngle(v3(0, 1, 0), t * Math.PI * 2);
      mtx.compose(v3(x, 0, z), q, v3(s * (0.85 + t * 0.3), s, s * (0.85 + t * 0.3)));
      m.setMatrixAt(i, mtx);
      c.setHSL(0, 0, 0.75 + t * 0.25);
      m.setColorAt(i, c);
    });
    scene.add(m);
  });
}

/** Scatter tree spots in a band outside a rectangle (inner margin to outer margin). */
export function forestBand(x0: number, x1: number, z0: number, z1: number, inner: number, outer: number, n: number, seed = 3,
  keepOut: (x: number, z: number) => boolean = () => false) {
  const r = rng(seed), out: [number, number, number][] = [];
  let guard = 0;
  while (out.length < n && guard++ < n * 20) {
    const x = x0 - outer + r() * (x1 - x0 + 2 * outer), z = z0 - outer + r() * (z1 - z0 + 2 * outer);
    const dx = Math.max(x0 - x, 0, x - x1), dz = Math.max(z0 - z, 0, z - z1);
    const d = Math.max(dx, dz);
    if (d < inner || d > outer || keepOut(x, z)) continue;
    // denser and taller further out
    const s = 0.75 + 0.6 * ((d - inner) / (outer - inner)) * r() + r() * 0.35;
    out.push([x, z, s]);
  }
  return out;
}
