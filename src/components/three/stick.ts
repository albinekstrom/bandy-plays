/* The bandy club: a straight, slightly tapered carbon shaft that runs in one long bend
   into a flat, curved blade whose toe hooks to the forehand side, the face a little
   cupped. Two swept meshes (the shaft, stretched to reach the top hand, and the bend
   with the blade), built once and shared by every skater.
   Stick frame: the shaft along +y from the joint (y = 0) up; below the joint the bend
   and the blade curve towards +x; z is to the blade's right (its forehand faces -z). */
import * as THREE from "three";
import { canvasTex } from "./common";

const LIE = 66 * (Math.PI / 180); // the shaft's angle above the ice when the blade lies flat
const S0 = 0.02, S1 = 0.3, LOWER = 0.5; // straight, bend ends, blade ends (centreline metres below the joint)
const TOE_RISE = 0.42; // radians the blade curves up again towards the toe
const HOOK = 0.035, CUP = 0.004; // toe out to the side, face depth (metres)
const UPPER = 0.8; // nominal shaft length above the joint; scaled per frame to reach the top hand
const OVER = 0.07; // shaft above the top hand
const CORNER = 4; // points on each rounded corner of the section
const RING = 4 * CORNER + 1; // one more: the seam, for the texture
const V = 0.05; // metres per texture v

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

interface Buf { pos: number[]; nor: number[]; uv: number[]; idx: number[] }

/** A rounded-rectangle section at c: half-width a along N, half-thickness b along B,
    the face along N pushed by `cup` towards -B at its edges. */
function ring(o: Buf, c: THREE.Vector3, N: THREE.Vector3, B: THREE.Vector3, a: number, b: number, cup: number, v: number) {
  const r = Math.min(a, b) * 0.8;
  for (let k = 0; k < RING; k++) {
    const q = Math.floor(k / CORNER) % 4, j = k === RING - 1 ? 0 : k % CORNER;
    const phi = (q + j / (CORNER - 1)) * (Math.PI / 2);
    const cx = Math.cos(phi), cy = Math.sin(phi);
    const x = (q === 0 || q === 3 ? 1 : -1) * (a - r) + r * cx;
    const y = (q < 2 ? 1 : -1) * (b - r) + r * cy - cup * (x / a) ** 2;
    o.pos.push(c.x + N.x * x + B.x * y, c.y + N.y * x + B.y * y, c.z + N.z * x + B.z * y);
    o.nor.push(N.x * cx + B.x * cy, N.y * cx + B.y * cy, N.z * cx + B.z * cy);
    o.uv.push(k / (RING - 1), v);
  }
}

/** Quads between consecutive rings (frames with T × N = B face outwards). */
function skin(o: Buf, first: number, rings: number) {
  for (let i = 0; i < rings - 1; i++) {
    for (let j = 0; j < RING - 1; j++) {
      const a = (first + i) * RING + j, c = a + RING;
      o.idx.push(a, a + 1, c, a + 1, c + 1, c);
    }
  }
}

/** Close the end of the sweep at ring `at`, facing `out` (+1: along the sweep). */
function cap(o: Buf, at: number, T: THREE.Vector3, out: 1 | -1) {
  const base = o.pos.length / 3;
  let cx = 0, cy = 0, cz = 0;
  for (let k = 0; k < RING; k++) {
    const p = (at * RING + k) * 3;
    o.pos.push(o.pos[p], o.pos[p + 1], o.pos[p + 2]);
    o.nor.push(T.x * out, T.y * out, T.z * out);
    o.uv.push(0.5, 0);
    if (k < RING - 1) { cx += o.pos[p]; cy += o.pos[p + 1]; cz += o.pos[p + 2]; }
  }
  const n = RING - 1;
  o.pos.push(cx / n, cy / n, cz / n); o.nor.push(T.x * out, T.y * out, T.z * out); o.uv.push(0.5, 0);
  const mid = base + RING;
  for (let k = 0; k < RING - 1; k++) {
    if (out > 0) o.idx.push(mid, base + k, base + k + 1);
    else o.idx.push(mid, base + k + 1, base + k);
  }
}

const geometry = (o: Buf) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(o.pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(o.nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(o.uv, 2));
  g.setIndex(o.idx);
  return g;
};

/** Shaft from the butt down to the joint; groups: grip, carbon, label, carbon. */
function upperGeo() {
  const o: Buf = { pos: [], nor: [], uv: [], idx: [] };
  const T = new THREE.Vector3(0, -1, 0), N = new THREE.Vector3(1, 0, 0), B = new THREE.Vector3(0, 0, 1);
  const c = new THREE.Vector3();
  // [height, knob]: the rubber end knob, the grip down to 0.28 m below the butt, a label band
  const at: [number, number][] = [[UPPER, 0.003], [UPPER - 0.016, 0.003], [UPPER - 0.024, 0], [UPPER - 0.28, 0], [0.22, 0], [0.16, 0], [0, 0]];
  for (const [y, knob] of at) {
    const f = y / UPPER; // slightly thicker towards the hands
    ring(o, c.set(0, y, 0), N, B, 0.0135 + 0.0015 * f + knob, 0.01 + 0.001 * f + knob, 0, (UPPER - y) / V);
  }
  skin(o, 0, at.length);
  const quads = (RING - 1) * 6;
  cap(o, 0, T, -1);
  const g = geometry(o);
  g.addGroup(0, 3 * quads, 1); // knob and grip
  g.addGroup(3 * quads, quads, 0);
  g.addGroup(4 * quads, quads, 2); // label
  g.addGroup(5 * quads, quads, 0);
  g.addGroup(6 * quads, (RING - 1) * 3, 1); // the butt
  return g;
}

/** The bend and the blade, from the joint down. Also returns the point that touches the ice. */
function lowerGeo() {
  const o: Buf = { pos: [], nor: [], uv: [], idx: [] };
  // the centreline in the shaft's plane: u forward along the ice, v up; turned by curvature
  const STEPS = 860, ds = LOWER / STEPS, A = (2 * LIE) / (S1 - S0), K = (2 * TOE_RISE) / (LOWER - S1);
  const line: THREE.Vector3[] = [];
  let u = 0, w = 0, th = -LIE;
  for (let i = 0; i <= STEPS; i++) {
    const s = i * ds;
    const hook = -HOOK * smooth(S1 - 0.06, LOWER, s) ** 2;
    // into the shaft's frame: x = u sin + v cos, y = -u cos + v sin
    line.push(new THREE.Vector3(u * Math.sin(LIE) + w * Math.cos(LIE), -u * Math.cos(LIE) + w * Math.sin(LIE), hook));
    const k = s < S0 ? 0 : s < S1 ? A * Math.sin((Math.PI * (s - S0)) / (S1 - S0)) ** 2 : (K * (s - S1)) / (LOWER - S1);
    th += k * ds;
    u += Math.cos(th) * ds; w += Math.sin(th) * ds;
  }
  const RINGS = 40, T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3();
  for (let r = 0; r <= RINGS; r++) {
    const s = (r / RINGS) * LOWER, i = Math.round(s / ds);
    T.subVectors(line[Math.min(STEPS, i + 1)], line[Math.max(0, i - 1)]).normalize();
    B.set(0, 0, 1).addScaledVector(T, -T.z).normalize();
    N.crossVectors(B, T);
    // the section flattens through the bend into the blade, which narrows a little to a round toe
    const blade = smooth(0.1, 0.3, s);
    const toe = Math.max(0, (s - (LOWER - 0.03)) / 0.03);
    const a = (0.0135 + 0.0155 * blade - 0.006 * smooth(0.32, LOWER, s)) * Math.sqrt(1 - 0.9 * toe * toe);
    ring(o, line[i], N, B, a, 0.01 - 0.0035 * blade - 0.001 * toe, CUP * smooth(S1 - 0.08, S1 + 0.02, s), s / V);
  }
  skin(o, 0, RINGS + 1);
  cap(o, RINGS, T, 1);
  // the lowest point, with the ice's up in this frame
  const up = new THREE.Vector3(Math.cos(LIE), Math.sin(LIE), 0), p = new THREE.Vector3(), contact = new THREE.Vector3();
  let low = Infinity;
  for (let k = 0; k < o.pos.length; k += 3) {
    p.fromArray(o.pos, k);
    if (p.dot(up) < low) { low = p.dot(up); contact.copy(p); }
  }
  return { geo: geometry(o), contact, up };
}

/* Carbon: glossy, the twill weave only in how the light catches it; the grip: matt, wound. */
const data = (t: THREE.Texture) => { t.colorSpace = THREE.NoColorSpace; return t; };
let shared: { lower: THREE.BufferGeometry; upper: THREE.BufferGeometry; contact: THREE.Vector3; up: THREE.Vector3; carbon: THREE.Material; grip: THREE.Material } | null = null;
const labels = new Map<number, THREE.Material>();
function parts() {
  if (shared) return shared;
  const { geo, contact, up } = lowerGeo();
  const weave = data(canvasTex(32, 32, g => {
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
      const l = (i + j) % 4 < 2 ? 150 : 255;
      g.fillStyle = `rgb(${l},${l},${l})`; g.fillRect(i * 4, j * 4, 4, 4);
    }
  }, [3, 2]));
  const wrap = data(canvasTex(32, 32, g => {
    g.fillStyle = "#808080"; g.fillRect(0, 0, 32, 32);
    g.strokeStyle = "#fff"; g.lineWidth = 3;
    for (let k = -32; k < 64; k += 8) { g.beginPath(); g.moveTo(k, 0); g.lineTo(k + 32, 32); g.stroke(); }
  }, [3, 2]));
  shared = {
    lower: geo, upper: upperGeo(), contact, up,
    carbon: new THREE.MeshStandardMaterial({ color: 0x22262b, roughness: 0.34, roughnessMap: weave, metalness: 0.05 }),
    grip: new THREE.MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.92, bumpMap: wrap, bumpScale: 2 }),
  };
  /* View3D disposes everything when it closes: build afresh next time */
  shared.lower.addEventListener("dispose", () => { shared = null; labels.clear(); });
  return shared;
}
const label = (c: number) => {
  if (!labels.has(c)) labels.set(c, new THREE.MeshStandardMaterial({ color: c, roughness: 0.35, metalness: 0.1 }));
  return labels.get(c)!;
};

const _top = new THREE.Vector3(), _e = new THREE.Vector3(), _f = new THREE.Vector3();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _q = new THREE.Quaternion();

/** A club with a band in `band`'s colour. place() runs the shaft through the top hand and
    sets the blade's lowest point on `heel`, upright on the ice; it writes the lower hand
    (on the shaft, `along` of the way down to the heel) to `lowHand`. Same frame for all three. */
export function buildStick(band: number) {
  const p = parts();
  const group = new THREE.Group();
  const upper = new THREE.Mesh(p.upper, [p.carbon, p.grip, label(band)]);
  group.add(new THREE.Mesh(p.lower, p.carbon), upper);

  function place(top: THREE.Vector3, heel: THREE.Vector3, lowHand: THREE.Vector3, along: number) {
    const C = p.contact, D = top.distanceTo(heel);
    // how far up the shaft the top hand is, so that it is D from the blade's contact point
    const t = C.y + Math.sqrt(Math.max(0.04, D * D - C.x * C.x - C.z * C.z));
    upper.scale.y = Math.max(0.3, t + OVER) / UPPER;
    // turn the stick so the contact point lies towards the heel from the top hand...
    _e.subVectors(C, _top.set(0, t, 0)).normalize();
    _f.subVectors(heel, top).normalize();
    group.quaternion.setFromUnitVectors(_e, _f);
    // ...then roll it about that line until the blade stands upright on the ice
    _a.copy(p.up).applyQuaternion(group.quaternion).addScaledVector(_f, -_f.dot(_a));
    _b.set(0, 1, 0).addScaledVector(_f, -_f.y);
    _q.setFromAxisAngle(_f, Math.atan2(_c.crossVectors(_a, _b).dot(_f), _a.dot(_b)));
    group.quaternion.premultiply(_q);
    group.position.copy(top).sub(_top.applyQuaternion(group.quaternion));
    lowHand.set(0, Math.max(0.05, t - along * D), 0).applyQuaternion(group.quaternion).add(group.position);
  }
  return { group, place };
}
