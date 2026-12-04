/* The skater's body from a model (public/media/models/player.glb, built by
   scripts/build-player-model.mts from Quaternius' CC0 base character): loaded once when the
   3D view first needs it (nothing loads before), cloned per player (geometry shared), the kit
   painted per player.
   No animation clips: pose() sets the bones every frame, the legs and arms by two-bone IK
   towards the skates and the hands on the club.
   Frames: "S" is the skater's (x forward, y up, z to his right; skater.ts), "M" the model's
   (glTF: +z forward, y up, +x to his left). Bones point along their own +y. */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";

const URL = "/media/models/player.glb"; // under /media: open without login (the demo, shared plays)

/* scratch: pose() runs for every player every frame, so it allocates nothing */
const _u = new THREE.Vector3(), _p = new THREE.Vector3();

/** Knee/elbow for a two-bone limb from a to b, bending towards `bend`; written to `out`. */
export function joint(a: THREE.Vector3, b: THREE.Vector3, l1: number, l2: number, bend: THREE.Vector3, out: THREE.Vector3) {
  _u.subVectors(b, a);
  const d = Math.min(_u.length(), l1 + l2 - 1e-3);
  _u.normalize();
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  _p.copy(_u).multiplyScalar(bend.dot(_u));
  _p.subVectors(bend, _p).normalize();
  return out.copy(a).addScaledVector(_u, along).addScaledVector(_p, h);
}

/* the bones pose() sets, parents before children */
const BONES = [
  "root", "pelvis", "spine_01", "spine_02", "spine_03", "neck_01", "Head",
  "clavicle_l", "upperarm_l", "lowerarm_l", "hand_l", "clavicle_r", "upperarm_r", "lowerarm_r", "hand_r",
  "thigh_l", "calf_l", "foot_l", "thigh_r", "calf_r", "foot_r",
] as const;
type BoneName = (typeof BONES)[number];
const B = Object.fromEntries(BONES.map((b, i) => [b, i])) as Record<BoneName, number>;
const FINGERS = ["index", "middle", "ring", "pinky"];

export interface PlayerModel {
  scene: THREE.Object3D;
  /** Each posed bone at rest, in M. */
  restQ: THREE.Quaternion[];
  restP: THREE.Vector3[];
  /** The face's skin colour (the neck) and the shirt's size in metres (round, high). */
  skin: string;
  shirt: [number, number];
  /** The head's bounds in the Head bone's frame: min xyz, max xyz. */
  headBox: number[];
}

let loading = false;
let ready: PlayerModel | null = null;
/** When the last load failed: no new try within RETRY_MS (a closed and reopened view). */
let failedAt = -Infinity;
const RETRY_MS = 60_000;
/** Who waits for the model; each skater takes itself off when its view closes. */
const waiting = new Set<(m: PlayerModel) => void>();
/** The model if it has loaded. */
export const playerModel = () => ready;
/** Calls `cb` once when the model has loaded (and starts loading it, once); returns a function
    that cancels the call. The pending load holds only this set, never a closed view. A failure
    is remembered: the simple body stays, and the next try waits RETRY_MS. */
export function whenPlayerModel(cb: (m: PlayerModel) => void): () => void {
  if (ready) { cb(ready); return () => {}; }
  if (performance.now() - failedAt < RETRY_MS) return () => {};
  waiting.add(cb);
  if (!loading) {
    loading = true;
    new GLTFLoader().loadAsync(URL).then(gltf => prepare(gltf.scene)).then(
      m => { ready = m; for (const w of [...waiting]) w(m); },
      e => { failedAt = performance.now(); console.warn("player model:", e); },
    ).finally(() => { loading = false; waiting.clear(); });
  }
  return () => { waiting.delete(cb); };
}

function prepare(scene: THREE.Object3D): PlayerModel {
  scene.updateMatrixWorld(true);
  const restQ: THREE.Quaternion[] = [], restP: THREE.Vector3[] = [];
  for (const name of BONES) {
    const b = scene.getObjectByName(name);
    if (!b) throw new Error(`player model: no bone ${name}`);
    restQ.push(b.getWorldQuaternion(new THREE.Quaternion()));
    restP.push(b.getWorldPosition(new THREE.Vector3()));
  }
  let skin = "#c08060", shirt: [number, number] = [1, 0.62];
  scene.traverse(o => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (m?.name === "kit") {
      const x = m.userData as { skin?: number[]; shirt?: [number, number] };
      if (x.skin) skin = `rgb(${x.skin.join(",")})`;
      if (x.shirt) shirt = x.shirt;
    }
  });
  const headBox = (scene.getObjectByName("Head")!.userData.box as number[] | undefined) ?? [-0.09, -0.02, -0.09, 0.09, 0.21, 0.13];
  return { scene, restQ, restP, skin, shirt, headBox };
}

/** What the skater's legs and arms are doing this frame, all in S. */
export interface Frame {
  /** Hips above the ice, sideways sway (radians). */
  hipY: number; roll: number;
  /** Where the ankles go and how each skate is turned (radians about y). */
  ankle: [THREE.Vector3, THREE.Vector3]; yaw: [number, number];
  /** Where the hands hold the club: left (top), right (lower). */
  hand: [THREE.Vector3, THREE.Vector3];
  /** The head turned from straight ahead: yaw (to his right) and pitch (up), radians. */
  look: [number, number];
}

/* the stance: how far each part of the trunk leans forward (radians, about M's x) */
const LEAN = { pelvis: 0.38, spine_01: 0.5, spine_02: 0.6, spine_03: 0.66, neck_01: 0.36, Head: 0.08 };
const CURL = 1.15; // a fist round the club, spread over three finger joints

const toM = (s: THREE.Vector3, out: THREE.Vector3) => out.set(-s.z, s.y, s.x);
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);

/** Rotation taking the frame (along a, facing f) to (along a1, facing f1); a ⟂ f. */
const _m = new THREE.Matrix4(), _w = new THREE.Vector3();
function frameQuat(a: THREE.Vector3, f: THREE.Vector3, out: THREE.Quaternion) {
  _w.crossVectors(a, f);
  return out.setFromRotationMatrix(_m.makeBasis(a, f, _w));
}

/** Round the body in any pose, in M (the ankles, the hands and the club's grip are within it). */
const BODY_SPHERE = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.4);

/** One player's body: the model cloned, his kit on it. `kitMap` is his painted kit. */
export function buildModelBody(m: PlayerModel, kitMap: THREE.Texture) {
  const group = cloneSkinned(m.scene) as THREE.Object3D;
  const wrap = new THREE.Group();
  wrap.rotation.y = Math.PI / 2; // M's +z forward to S's +x
  wrap.add(group);

  const kit = new THREE.MeshStandardMaterial({ map: kitMap, roughness: 0.82 });
  const parts: THREE.SkinnedMesh[] = [];
  group.traverse(o => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) parts.push(o as THREE.SkinnedMesh); });
  // one skeleton for all his parts (the clone gives each its own): one bone texture to upload
  // per render, not one per part. The file has one skin, so bones and inverses are the same.
  const skeleton = parts[0].skeleton;
  for (const s of parts.slice(1)) {
    s.skeleton.dispose();
    s.bind(skeleton, s.bindMatrix);
  }
  // the view disposes every material when it closes: free the bone texture with them
  kit.addEventListener("dispose", () => skeleton.dispose());
  group.updateMatrixWorld(true);
  const toLocal = new THREE.Matrix4();
  for (const s of parts) {
    s.castShadow = true;
    if ((s.material as THREE.Material).name === "kit") s.material = kit;
    // culled by a fixed sphere round any pose (the rest pose's bounds would miss the posed
    // body; three culls a skinned mesh by its own boundingSphere, in its local frame)
    toLocal.copy(s.matrixWorld).invert().multiply(group.matrixWorld);
    s.boundingSphere = new THREE.Sphere(BODY_SPHERE.center.clone().applyMatrix4(toLocal), BODY_SPHERE.radius * toLocal.getMaxScaleOnAxis());
  }

  const bones = BONES.map(n => group.getObjectByName(n) as THREE.Bone);
  const parent = BONES.map(n => {
    const p = group.getObjectByName(n)!.parent!;
    const i = BONES.indexOf(p.name as BoneName);
    return i; // -1: the armature (identity)
  });

  // fists: every finger joint bent towards the palm (about M's z at rest)
  for (const side of ["l", "r"] as const) {
    const axis = new THREE.Vector3(0, 0, side === "l" ? -1 : 1);
    for (const f of FINGERS) for (const k of [1, 2, 3]) {
      const b = group.getObjectByName(`${f}_0${k}_${side}`);
      if (!b) continue;
      const qw = b.getWorldQuaternion(new THREE.Quaternion()).invert();
      b.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(axis.clone().applyQuaternion(qw), CURL / 3 + (k === 1 ? 0.25 : 0)));
    }
  }

  // limbs: lengths, and each bone's rest frame (along it, and which way its front faces)
  const len = (b: BoneName) => bones[B[b] + 1].position.length();
  const L = { thigh: len("thigh_l"), calf: len("calf_l"), upper: len("upperarm_l"), fore: len("lowerarm_l") };
  const restFrame = (b: number, front: THREE.Vector3) => {
    const a = Y.clone().applyQuaternion(m.restQ[b]);
    const f = front.clone().addScaledVector(a, -front.dot(a)).normalize();
    return frameQuat(a, f, new THREE.Quaternion()).invert().multiply(m.restQ[b]); // rest relative to its frame
  };
  const BACK = new THREE.Vector3(0, 0, -1);
  const limbRest = BONES.map((n, i) => /^(thigh|calf)/.test(n) ? restFrame(i, Z) : /^(upperarm|lowerarm)/.test(n) ? restFrame(i, BACK) : null);

  // per-player scratch, reused every frame
  const qM = BONES.map(() => new THREE.Quaternion()), pM = BONES.map(() => new THREE.Vector3());
  const q = new THREE.Quaternion(), qi = new THREE.Quaternion(), lean = new THREE.Quaternion(), roll = new THREE.Quaternion();
  const nod = new THREE.Quaternion(), turn = new THREE.Quaternion();
  const a = new THREE.Vector3(), f = new THREE.Vector3(), v = new THREE.Vector3(), mid = new THREE.Vector3();
  const end = new THREE.Vector3(), hint = new THREE.Vector3(), grip = new THREE.Vector3();
  const LEG_BEND = [new THREE.Vector3(0.15, 0.2, 1), new THREE.Vector3(-0.15, 0.2, 1)];
  const ARM_BEND = [new THREE.Vector3(0.8, -1, -0.3), new THREE.Vector3(-0.8, -1, -0.3)];

  /** Bone i to rotation `rot` in M; to position `pos` in M, or where its parent carries it. */
  function set(i: number, rot: THREE.Quaternion, pos?: THREE.Vector3) {
    const p = parent[i], bone = bones[i];
    if (p < 0) { bone.quaternion.copy(rot); if (pos) bone.position.copy(pos); qM[i].copy(rot); pM[i].copy(pos ?? bone.position); return; }
    qi.copy(qM[p]).invert();
    if (pos) bone.position.copy(v.subVectors(pos, pM[p]).applyQuaternion(qi));
    pM[i].copy(v.copy(bone.position).applyQuaternion(qM[p])).add(pM[p]);
    bone.quaternion.copy(qi).multiply(rot);
    qM[i].copy(rot);
  }
  /** Bone i keeps its own rotation and follows its parent. */
  const follow = (i: number) => set(i, q.copy(qM[parent[i]]).multiply(bones[i].quaternion));
  /** A limb bone along `along`, its front towards `front`. */
  function aim(i: number, along: THREE.Vector3, front: THREE.Vector3) {
    a.copy(along).normalize();
    f.copy(front).addScaledVector(a, -front.dot(a)).normalize();
    set(i, frameQuat(a, f, q).multiply(limbRest[i]!));
  }
  /** Upper and lower bone from i's joint to `target`, bending towards `bend`. */
  function limb(i: number, target: THREE.Vector3, l1: number, l2: number, bend: THREE.Vector3) {
    // the joint is where its parent puts it
    pM[i].copy(v.copy(bones[i].position).applyQuaternion(qM[parent[i]])).add(pM[parent[i]]);
    joint(pM[i], target, l1, l2, bend, mid);
    aim(i, a.subVectors(mid, pM[i]), hint.copy(bend));
    aim(i + 1, end.subVectors(target, mid), hint.copy(bend));
  }

  function pose(fr: Frame) {
    set(B.root, m.restQ[B.root], m.restP[B.root]);
    // hips: low, a little back, swaying with the stride
    roll.setFromAxisAngle(Z, fr.roll);
    lean.setFromAxisAngle(X, LEAN.pelvis);
    set(B.pelvis, q.copy(roll).multiply(lean).multiply(m.restQ[B.pelvis]), v.set(-fr.roll * 0.04, fr.hipY + 0.03, -0.04));
    for (const n of ["spine_01", "spine_02", "spine_03", "neck_01", "Head"] as const) {
      lean.setFromAxisAngle(X, LEAN[n]);
      const neck = n === "Head" || n === "neck_01";
      roll.setFromAxisAngle(Z, fr.roll * (neck ? 0.2 : 0.6));
      q.copy(roll).multiply(lean).multiply(m.restQ[B[n]]);
      if (neck) {
        // the gaze: the neck takes part of the turn, the head all of it (to the right is M's -y)
        const k = n === "Head" ? 1 : 0.4;
        q.premultiply(nod.setFromAxisAngle(X, -fr.look[1] * k)).premultiply(turn.setFromAxisAngle(Y, -fr.look[0] * k));
      }
      set(B[n], q);
    }
    // legs to the skates, the feet flat on them
    for (let s = 0; s < 2; s++) {
      const t = s ? B.thigh_r : B.thigh_l;
      limb(t, toM(fr.ankle[s], end), L.thigh, L.calf, LEG_BEND[s]);
      lean.setFromAxisAngle(Y, fr.yaw[s]);
      set(t + 2, q.copy(lean).multiply(m.restQ[t + 2]));
    }
    // arms to the club: the wrist a hand's breadth short of the grip
    for (let s = 0; s < 2; s++) {
      const c = s ? B.clavicle_r : B.clavicle_l;
      follow(c);
      pM[c + 1].copy(v.copy(bones[c + 1].position).applyQuaternion(qM[c])).add(pM[c]);
      toM(fr.hand[s], grip);
      grip.addScaledVector(v.subVectors(grip, pM[c + 1]).normalize(), -0.075);
      limb(c + 1, grip, L.upper, L.fore, ARM_BEND[s]);
      follow(c + 3);
    }
  }

  // a frame for the helmet: x forward, y up, z right (as the skater's), at the middle of the
  // skull, scaled to a head 0.184 m wide
  const [x0, y0, z0, x1, y1, z1] = m.headBox;
  const back = m.restQ[B.Head].clone().invert();
  const fwd = Z.clone().applyQuaternion(back), up = Y.clone().applyQuaternion(back);
  const head = new THREE.Group();
  head.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(fwd, up, new THREE.Vector3().crossVectors(fwd, up)));
  head.position.set((x0 + x1) / 2, y0 + (y1 - y0) * 0.56, (z0 + z1) / 2 - 0.006);
  head.scale.setScalar(((x1 - x0) / 0.184) * 1.02);
  bones[B.Head].add(head);

  return { root: wrap, pose, head };
}
