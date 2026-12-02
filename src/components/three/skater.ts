/* A bandy player: helmet with a face cage, a jersey with his number on the back,
   padded pants, socks, skates and a club, in a forward-leaning skating stance.
   update(t) runs a slow skating stride in place (legs by two-bone IK, so the skates
   stay on the ice). Local frame: x forward, y up, z to the player's right. */
import * as THREE from "three";
import { canvasTex } from "./common";

export interface Kit {
  jersey: number; sleeve: number; pants: number; socks: number; helmet: number; glove: number;
  /** Shoulders, hem and the number on the back. */
  trim: number;
}
export const KIT_US: Kit = { jersey: 0xf2c100, sleeve: 0xf2c100, pants: 0x1b3f8f, socks: 0xf2c100, helmet: 0x1b3f8f, glove: 0x14171b, trim: 0x1b3f8f };
export const KIT_THEM: Kit = { jersey: 0x1b3f8f, sleeve: 0x1b3f8f, pants: 0x16233a, socks: 0xeef1f4, helmet: 0xeef1f4, glove: 0x16233a, trim: 0xeef1f4 };

const SKIN = 0xdfb594, BOOT = 0x15181c, BLADE = 0xcfd6dc, SHAFT = 0xcfa76a, TAPE = 0x1c1f24;
const THIGH = 0.46, SHIN = 0.46, UPPER = 0.3, FORE = 0.28;
const mats = new Map<string, THREE.MeshStandardMaterial>();
const mat = (c: number, roughness = 0.85) => {
  const key = `${c}/${roughness}`;
  if (!mats.has(key)) mats.set(key, new THREE.MeshStandardMaterial({ color: c, roughness }));
  return mats.get(key)!;
};
const hex = (c: number) => "#" + c.toString(16).padStart(6, "0");

/* scratch vectors: update() runs for every player every frame, so it allocates nothing */
const _u = new THREE.Vector3(), _p = new THREE.Vector3(), _d = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/** Knee/elbow for a two-bone limb from a to b, bending towards `bend`; written to `out`. */
function joint(a: THREE.Vector3, b: THREE.Vector3, l1: number, l2: number, bend: THREE.Vector3, out: THREE.Vector3) {
  _u.subVectors(b, a);
  const d = Math.min(_u.length(), l1 + l2 - 1e-3);
  _u.normalize();
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  _p.copy(_u).multiplyScalar(bend.dot(_u));
  _p.subVectors(bend, _p).normalize();
  return out.copy(a).addScaledVector(_u, along).addScaledVector(_p, h);
}

/** A capsule that is re-aimed between two points every frame. */
function limb(radius: number, material: THREE.Material, parent: THREE.Object3D) {
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(radius, 1, 4, 10), material);
  parent.add(m);
  return (a: THREE.Vector3, b: THREE.Vector3) => {
    _d.subVectors(b, a);
    const len = _d.length();
    m.position.addVectors(a, b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(UP, _d.normalize());
    m.scale.y = Math.max(0.01, len) / (1 + 2 * radius); // capsule is 1 + 2r tall unscaled
  };
}

/* The trunk from the hips (y = 0) to the neck, turned on a lathe. The heights are evenly
   spaced, so the jersey's picture is not stretched: v runs straight up the body. */
const TRUNK_R = [0.03, 0.15, 0.176, 0.176, 0.17, 0.18, 0.196, 0.206, 0.2, 0.16, 0.075, 0.055];
const TRUNK_Y0 = -0.06, TRUNK_H = 0.74;
const trunkGeo = () => {
  const pts = TRUNK_R.map((r, j) => new THREE.Vector2(r, TRUNK_Y0 + (TRUNK_H * j) / (TRUNK_R.length - 1)));
  const g = new THREE.LatheGeometry(pts, 20);
  g.scale(0.74, 1, 1.2); // wider at the shoulders than deep (the normals follow, so the seam at the side stays smooth)
  return g;
};

/** The jersey laid flat: u goes round the body (right side, chest, left side, back), v up. */
function jerseyTex(kit: Kit, number: number) {
  const W = 256, H = 128, y = (m: number) => H - ((m - TRUNK_Y0) / TRUNK_H) * H; // metres above the hips to canvas y
  return canvasTex(W, H, g => {
    g.fillStyle = hex(kit.jersey); g.fillRect(0, 0, W, H);
    g.fillStyle = hex(kit.trim);
    g.fillRect(0, 0, W, y(0.52));                 // shoulders and collar
    g.fillRect(0, y(0.12), W, 3);                 // hem
    g.fillStyle = hex(kit.pants); g.fillRect(0, y(0.1), W, H);
    g.fillStyle = hex(kit.trim);
    g.textAlign = "center"; g.textBaseline = "middle";
    g.font = "bold 44px 'Barlow Condensed', 'Arial Narrow', sans-serif";
    g.fillText(String(number), W * 0.75, y(0.33)); // back
  });
}

/** The face cage: a see-through grid. One texture for everybody. */
let cage: THREE.Texture | null = null;
const cageTex = () => (cage ??= (() => {
  const t = canvasTex(32, 32, g => {
    g.strokeStyle = "#474d55"; g.lineWidth = 2.5;
    for (const k of [0, 16, 32]) { g.beginPath(); g.moveTo(k, 0); g.lineTo(k, 32); g.moveTo(0, k); g.lineTo(32, k); g.stroke(); }
  }, [3, 2]);
  t.addEventListener("dispose", () => { cage = null; });
  return t;
})());

/** A soft round shadow under the body: what the hall's many lamps leave, and the whole shadow on a phone. */
let blob: THREE.Texture | null = null;
const blobTex = () => (blob ??= (() => {
  const t = canvasTex(64, 64, g => {
    const grd = g.createRadialGradient(32, 32, 2, 32, 32, 32);
    grd.addColorStop(0, "rgba(12,22,34,.62)"); grd.addColorStop(0.45, "rgba(12,22,34,.26)"); grd.addColorStop(1, "rgba(12,22,34,0)");
    g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  });
  t.addEventListener("dispose", () => { blob = null; });
  return t;
})());

export function buildSkater(kit: Kit, opts: { phase: number; holder: boolean; number: number }) {
  const root = new THREE.Group();

  // trunk: leaning forward, built around the hips
  const LEAN = 0.62; // radians (~35°)
  const torso = new THREE.Group();
  torso.add(new THREE.Mesh(trunkGeo(), new THREE.MeshStandardMaterial({ map: jerseyTex(kit, opts.number), roughness: 0.85 })));
  // head with helmet and cage, tilted back up to look ahead
  const head = new THREE.Group();
  head.position.y = 0.76;
  head.rotation.z = LEAN * 0.8;
  const face = new THREE.Mesh(new THREE.SphereGeometry(0.1, 16, 12), mat(SKIN, 0.7));
  face.scale.set(1, 1.12, 0.92);
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.118, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.5), mat(kit.helmet, 0.35));
  helmet.position.set(-0.012, 0.022, 0);
  helmet.scale.set(1.1, 1, 0.98);
  helmet.rotation.z = 0.22; // the peak up off the forehead, the back down over the neck
  // the helmet's sides, down over the ears
  const ears = new THREE.Mesh(new THREE.SphereGeometry(0.112, 16, 8, -Math.PI * 0.62, Math.PI * 1.24, Math.PI * 0.4, Math.PI * 0.3), mat(kit.helmet, 0.35));
  ears.position.set(-0.012, 0.022, 0);
  ears.scale.set(1.1, 1, 1);
  const grid = new THREE.Mesh(
    new THREE.SphereGeometry(0.12, 14, 6, Math.PI * 0.5 + 0.5, Math.PI - 1, Math.PI * 0.5, Math.PI * 0.33),
    new THREE.MeshStandardMaterial({ map: cageTex(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.4, metalness: 0.5 }),
  );
  grid.position.x = 0.012;
  head.add(face, helmet, ears, grid);
  torso.add(head);
  torso.rotation.z = -LEAN;
  root.add(torso);

  // limbs and kit pieces placed every frame
  const thighs = [limb(0.098, mat(kit.pants), root), limb(0.098, mat(kit.pants), root)];
  const shins = [limb(0.062, mat(kit.socks), root), limb(0.062, mat(kit.socks), root)];
  const uppers = [limb(0.074, mat(kit.sleeve), root), limb(0.074, mat(kit.sleeve), root)];
  const fores = [limb(0.06, mat(kit.sleeve), root), limb(0.06, mat(kit.sleeve), root)];
  const skates = [0, 1].map(() => {
    const g = new THREE.Group();
    const boot = new THREE.Mesh(new THREE.CapsuleGeometry(0.046, 0.16, 4, 10), mat(BOOT, 0.5));
    boot.rotation.z = Math.PI / 2;
    boot.position.set(0.035, 0.098, 0);
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.047, 0.05, 0.11, 10), mat(BOOT, 0.5));
    cuff.position.set(-0.04, 0.165, 0);
    const holder = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.03, 0.022), mat(0xe9ecef, 0.5));
    holder.position.set(0.035, 0.043, 0);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.028, 0.008), new THREE.MeshStandardMaterial({ color: BLADE, roughness: 0.25, metalness: 0.8 }));
    blade.position.set(0.045, 0.014, 0);
    g.add(boot, cuff, holder, blade);
    root.add(g);
    return g;
  });
  const gloves = [0, 1].map(() => {
    const g = new THREE.Mesh(new THREE.SphereGeometry(0.066, 10, 8), mat(kit.glove, 0.7));
    g.scale.set(1.15, 1, 0.9);
    root.add(g);
    return g;
  });
  // the club: straight shaft and a taped, curved blade, drawn between two points
  const shaft = limb(0.016, mat(SHAFT, 0.6), root);
  const bladeCurve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(-0.02, 0, -0.005), new THREE.Vector3(0.13, 0, 0.01), new THREE.Vector3(0.22, 0, 0.13));
  const stickBlade = new THREE.Mesh(new THREE.TubeGeometry(bladeCurve, 8, 0.02, 6), mat(TAPE, 0.7));
  stickBlade.scale.y = 1.5; // a flat blade standing on its edge
  root.add(stickBlade);

  root.traverse(o => { o.castShadow = true; });
  const SIZE = 0.96 + 0.08 * ((opts.phase * 7.3) % 1); // not everybody is the same height
  root.scale.setScalar(SIZE);

  // the soft shadow straight under him
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.15), new THREE.MeshBasicMaterial({ map: blobTex(), transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0.12, 0.011, 0);
  root.add(shadow);

  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const PERIOD = 1.6;
  let holder = opts.holder;
  // per-player scratch, reused every frame
  const hip = v(0, 0, 0), foot = v(0, 0, 0), knee = v(0, 0, 0), ankle = v(0, 0, 0);
  const heel = v(0, 0, 0), top = v(0, 0, 0), low = v(0, 0, 0), grip = v(0, 0, 0);
  const shoulderC = v(0, 0, 0), sh = v(0, 0, 0), elbow = v(0, 0, 0);
  const legBend = [v(1, 0.2, -0.15), v(1, 0.2, 0.15)], armBend = [v(-0.3, -1, -0.8), v(-0.3, -1, 0.8)];
  const lean = v(Math.sin(LEAN), Math.cos(LEAN), 0);
  const hands = [top, low];

  function update(t: number) {
    const ph = (t / PERIOD) * Math.PI * 2 + opts.phase;
    const hipY = 0.8 + 0.02 * Math.sin(ph * 2);
    const roll = 0.06 * Math.sin(ph);
    torso.position.set(0, hipY, 0);
    torso.rotation.x = roll;

    // legs: each pushes out to the side and back, then returns lifted
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      const lp = ph + (i ? Math.PI : 0);
      const push = Math.max(0, Math.sin(lp)), back = Math.max(0, -Math.sin(lp));
      hip.set(-0.02, hipY - 0.05, s * 0.11 + roll * s * 0.3);
      foot.set(0.1 - 0.32 * push + 0.05 * back, 0.07 + 0.09 * back, s * (0.16 + 0.28 * push));
      joint(hip, foot, THIGH, SHIN, legBend[i], knee);
      thighs[i](hip, knee);
      shins[i](knee, ankle.set(foot.x, foot.y + 0.08, foot.z));
      skates[i].position.set(foot.x, foot.y - 0.07, foot.z);
      skates[i].rotation.y = -s * 0.35 * push;
    }

    // club: blade on the ice ahead (at the ball for the ball carrier), swaying a little
    const sweep = holder ? 0.18 * Math.sin(ph * 2) : 0.05 * Math.sin(ph);
    // the club's reach is in metres on the ice whatever his size, so the blade meets the ball
    heel.set(holder ? 0.95 : 0.75, 0.03, 0.12 + sweep).divideScalar(SIZE);
    top.set(0.28, hipY + 0.28, -0.12);
    low.copy(top).lerp(heel, 0.42);
    grip.copy(top).sub(heel).normalize().multiplyScalar(0.08).add(top);
    shaft(grip, heel);
    stickBlade.position.copy(heel);
    stickBlade.rotation.y = -0.2;

    // arms reach from the shoulders to the hands on the club
    shoulderC.set(0, hipY, 0).addScaledVector(lean, 0.5);
    shoulderC.z += roll * 0.3;
    for (let i = 0; i < 2; i++) {
      sh.copy(shoulderC);
      sh.z += (i ? 1 : -1) * 0.23;
      const hand = hands[i];
      joint(sh, hand, UPPER, FORE, armBend[i], elbow);
      uppers[i](sh, elbow);
      fores[i](elbow, hand);
      gloves[i].position.copy(hand);
    }
  }
  update(0);
  /** The ball carrier holds the club further out, at the ball. */
  const setHolder = (h: boolean) => { holder = h; };
  return { root, update, setHolder };
}
