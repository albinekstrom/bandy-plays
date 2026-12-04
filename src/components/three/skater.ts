/* A bandy player: helmet with a face cage, a shirt with his number on the back, padded
   pants, long socks, skates and a club, in a forward-leaning skating stance.
   The body is a rigged model (player.ts), loaded when the 3D view first opens; until it
   has loaded, or if it can't be, a body of simple shapes stands in. update(t, gait, look)
   poses him in place: the legs in the gait the view picked from his path (lib/gait; by
   two-bone IK, so the skates stay on the ice), the head turned to the ball (lib/gaze).
   Local frame: x forward, y up, z to the player's right. */
import * as THREE from "three";
import { canvasTex } from "./common";
import { REGION, SHIRT_MARGIN, SHIRT_U, STRIP_W, stripU } from "./kitlayout";
import { buildModelBody, joint, playerModel, whenPlayerModel, type Frame, type PlayerModel } from "./player";
import { buildStick } from "./stick";
import { footAt, gaitBody, newGait, type Foot, type Gait } from "@/lib/gait";
import { GAZE } from "@/lib/gaze";

export interface Kit {
  jersey: number; sleeve: number; pants: number; socks: number; helmet: number; glove: number;
  /** Shoulders, hem and the number on the back. */
  trim: number;
}
export const KIT_US: Kit = { jersey: 0xf2c100, sleeve: 0xf2c100, pants: 0x1b3f8f, socks: 0xf2c100, helmet: 0x1b3f8f, glove: 0x14171b, trim: 0x1b3f8f };
export const KIT_THEM: Kit = { jersey: 0x1b3f8f, sleeve: 0x1b3f8f, pants: 0x16233a, socks: 0xeef1f4, helmet: 0xeef1f4, glove: 0x16233a, trim: 0xeef1f4 };

const SKIN = 0xdfb594, BOOT = 0x15181c, BLADE = 0xcfd6dc;
const THIGH = 0.46, SHIN = 0.46, UPPER = 0.3, FORE = 0.28;
const mats = new Map<string, THREE.MeshStandardMaterial>();
const mat = (c: number, roughness = 0.85) => {
  const key = `${c}/${roughness}`;
  if (!mats.has(key)) mats.set(key, new THREE.MeshStandardMaterial({ color: c, roughness }));
  return mats.get(key)!;
};
const hex = (c: number) => "#" + c.toString(16).padStart(6, "0");
const NUMBER_FONT = "'Barlow Condensed', 'Arial Narrow', sans-serif";

/* scratch vectors: update() runs for every player every frame, so it allocates nothing */
const _d = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/** A capsule that is re-aimed between two points every frame. */
function limb(radius: number, material: THREE.Material, parent: THREE.Object3D) {
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(radius, 1, 4, 10), material);
  parent.add(m);
  const place = (a: THREE.Vector3, b: THREE.Vector3) => {
    _d.subVectors(b, a);
    const len = _d.length();
    m.position.addVectors(a, b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(UP, _d.normalize());
    m.scale.y = Math.max(0.01, len) / (1 + 2 * radius); // capsule is 1 + 2r tall unscaled
  };
  return Object.assign(place, { mesh: m });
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

/** The simple body's jersey laid flat: u goes round the body (right side, chest, left side, back), v up. */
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
    g.font = `bold 44px ${NUMBER_FONT}`;
    g.fillText(String(number), W * 0.75, y(0.33)); // back
  });
}

/** The model's kit (see kitlayout.ts): the shirt round the body with the number on the back,
    then a strip each for sleeves, pants, socks, gloves, boots and the neck. */
function kitTex(kit: Kit, number: number, m: PlayerModel) {
  const W = 256, H = 128;
  const t = canvasTex(W, H, g => {
    g.fillStyle = hex(kit.jersey); g.fillRect(0, 0, W, H);
    g.fillStyle = hex(kit.trim);
    g.fillRect(0, H * 0.955, W * SHIRT_MARGIN, H * 0.045); // hem
    // the number: as tall as a fifth of the shirt, not stretched by the unwrap
    const [round, high] = m.shirt, pxU = (W * SHIRT_U) / round, pxV = H / high;
    g.save();
    g.translate(W * SHIRT_U * 0.5, H * 0.36);
    g.scale(pxU / pxV, 1);
    g.textAlign = "center"; g.textBaseline = "middle";
    g.font = `bold ${Math.round(H * 0.4)}px ${NUMBER_FONT}`;
    g.fillText(String(number), 0, 0);
    g.restore();
    const strip = (region: number, colour: number | string) => {
      g.fillStyle = typeof colour === "number" ? hex(colour) : colour;
      g.fillRect(Math.floor(W * (stripU(region) - STRIP_W / 2)), 0, Math.ceil(W * STRIP_W) + 1, H);
    };
    strip(REGION.sleeve, kit.sleeve);
    g.fillStyle = hex(kit.trim); g.fillRect(W * (stripU(REGION.sleeve) - STRIP_W / 2), H * 0.88, W * STRIP_W, H * 0.07); // cuff
    strip(REGION.shorts, kit.pants);
    strip(REGION.socks, kit.socks);
    g.fillStyle = hex(kit.trim); g.fillRect(W * (stripU(REGION.socks) - STRIP_W / 2), H * 0.24, W * STRIP_W, H * 0.07); // band
    strip(REGION.glove, kit.glove);
    strip(REGION.boot, BOOT);
    strip(REGION.neck, m.skin);
  });
  t.flipY = false; // glTF's UVs
  return t;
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

/** Helmet with ear pieces and a face cage, around a head of radius ~0.1 at the origin. */
function buildHelmet(kit: Kit) {
  const g = new THREE.Group();
  const shell = new THREE.Mesh(new THREE.SphereGeometry(0.118, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.5), mat(kit.helmet, 0.35));
  shell.position.set(-0.012, 0.022, 0);
  shell.scale.set(1.1, 1, 0.98);
  shell.rotation.z = 0.22; // the peak up off the forehead, the back down over the neck
  // the helmet's sides, down over the ears
  const ears = new THREE.Mesh(new THREE.SphereGeometry(0.112, 16, 8, -Math.PI * 0.62, Math.PI * 1.24, Math.PI * 0.4, Math.PI * 0.3), mat(kit.helmet, 0.35));
  ears.position.set(-0.012, 0.022, 0);
  ears.scale.set(1.1, 1, 1);
  const grid = new THREE.Mesh(
    new THREE.SphereGeometry(0.12, 14, 6, Math.PI * 0.5 + 0.5, Math.PI - 1, Math.PI * 0.5, Math.PI * 0.33),
    new THREE.MeshStandardMaterial({ map: cageTex(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.4, metalness: 0.5 }),
  );
  grid.position.x = 0.012;
  g.add(shell, ears, grid);
  g.traverse(o => { o.castShadow = true; });
  return g;
}

interface Body {
  pose(f: Frame): void;
  /** Take it off the skater and free what is its own. */
  remove(): void;
}

/** The stand-in body: capsules and a lathed trunk. */
function simpleBody(kit: Kit, number: number, root: THREE.Object3D, helmet: THREE.Object3D, boots: THREE.Object3D[]): Body {
  const LEAN = 0.62; // radians (~35°)
  const jersey = new THREE.MeshStandardMaterial({ map: jerseyTex(kit, number), roughness: 0.85 });
  const torso = new THREE.Group();
  torso.add(new THREE.Mesh(trunkGeo(), jersey));
  // head, tilted back up to look ahead
  const head = new THREE.Group();
  head.position.y = 0.76;
  head.rotation.z = LEAN * 0.8;
  const face = new THREE.Mesh(new THREE.SphereGeometry(0.1, 16, 12), mat(SKIN, 0.7));
  face.scale.set(1, 1.12, 0.92);
  head.add(face, helmet);
  torso.add(head);
  torso.rotation.z = -LEAN;
  root.add(torso);
  const thighs = [limb(0.098, mat(kit.pants), root), limb(0.098, mat(kit.pants), root)];
  const shins = [limb(0.062, mat(kit.socks), root), limb(0.062, mat(kit.socks), root)];
  const uppers = [limb(0.074, mat(kit.sleeve), root), limb(0.074, mat(kit.sleeve), root)];
  const fores = [limb(0.06, mat(kit.sleeve), root), limb(0.06, mat(kit.sleeve), root)];
  const gloves = [0, 1].map(() => {
    const g = new THREE.Mesh(new THREE.SphereGeometry(0.066, 10, 8), mat(kit.glove, 0.7));
    g.scale.set(1.15, 1, 0.9);
    root.add(g);
    return g;
  });
  const own = [torso, face, ...[thighs, shins, uppers, fores].flat().map(l => l.mesh), ...gloves];
  own.forEach(o => o.traverse(x => { x.castShadow = true; }));
  boots.forEach(b => { b.visible = true; });

  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const hip = v(0, 0, 0), foot = v(0, 0, 0), knee = v(0, 0, 0), shoulderC = v(0, 0, 0), sh = v(0, 0, 0), elbow = v(0, 0, 0);
  const legBend = [v(1, 0.2, -0.15), v(1, 0.2, 0.15)], armBend = [v(-0.3, -1, -0.8), v(-0.3, -1, 0.8)];
  const lean = v(Math.sin(LEAN), Math.cos(LEAN), 0);
  return {
    pose(f) {
      torso.position.set(0, f.hipY, 0);
      torso.rotation.x = f.roll;
      for (let i = 0; i < 2; i++) {
        const s = i ? 1 : -1;
        hip.set(-0.02, f.hipY - 0.05, s * 0.11 + f.roll * s * 0.3);
        foot.copy(f.ankle[i]).y -= 0.08;
        joint(hip, foot, THIGH, SHIN, legBend[i], knee);
        thighs[i](hip, knee);
        shins[i](knee, f.ankle[i]);
      }
      // arms reach from the shoulders to the hands on the club
      shoulderC.set(0, f.hipY, 0).addScaledVector(lean, 0.5);
      shoulderC.z += f.roll * 0.3;
      for (let i = 0; i < 2; i++) {
        sh.copy(shoulderC);
        sh.z += (i ? 1 : -1) * 0.23;
        joint(sh, f.hand[i], UPPER, FORE, armBend[i], elbow);
        uppers[i](sh, elbow);
        fores[i](elbow, f.hand[i]);
        gloves[i].position.copy(f.hand[i]);
      }
      // the head turns to where he looks (yaw to his right, pitch up)
      head.rotation.set(0, -f.look[0], LEAN * 0.8 + f.look[1]);
    },
    remove() {
      head.remove(helmet);
      for (const o of own) {
        o.removeFromParent();
        o.traverse(x => { if ((x as THREE.Mesh).isMesh) (x as THREE.Mesh).geometry.dispose(); });
      }
      jersey.map?.dispose();
      jersey.dispose();
    },
  };
}

/** The model's body in his kit, the helmet on its head. */
function modelBody(m: PlayerModel, kit: Kit, number: number, root: THREE.Object3D, helmet: THREE.Object3D, boots: THREE.Object3D[]): Body {
  const body = buildModelBody(m, kitTex(kit, number, m));
  root.add(body.root);
  boots.forEach(b => { b.visible = false; }); // the model's feet are the boots
  body.head.add(helmet);
  return {
    pose: body.pose,
    remove() { body.root.removeFromParent(); },
  };
}

export function buildSkater(kit: Kit, opts: { phase: number; holder: boolean; number: number; onReady?: () => void }) {
  const root = new THREE.Group();
  const helmet = buildHelmet(kit);

  const boots: THREE.Object3D[] = [];
  const steel = new THREE.MeshStandardMaterial({ color: BLADE, roughness: 0.25, metalness: 0.8 });
  const skates = [0, 1].map(() => {
    const g = new THREE.Group();
    const boot = new THREE.Mesh(new THREE.CapsuleGeometry(0.046, 0.16, 4, 10), mat(BOOT, 0.5));
    boot.rotation.z = Math.PI / 2;
    boot.position.set(0.035, 0.098, 0);
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.047, 0.05, 0.11, 10), mat(BOOT, 0.5));
    cuff.position.set(-0.04, 0.165, 0);
    const holder = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.03, 0.022), mat(0xe9ecef, 0.5));
    holder.position.set(0.035, 0.043, 0);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.028, 0.008), steel);
    blade.position.set(0.045, 0.014, 0);
    g.add(boot, cuff, holder, blade);
    boots.push(boot, cuff);
    root.add(g);
    return g;
  });
  // the club, with a band in the team's colour: shaft through the top hand, blade on the ice
  const stick = buildStick(kit.jersey);
  root.add(stick.group);

  root.traverse(o => { o.castShadow = true; });
  const SIZE = 0.96 + 0.08 * ((opts.phase * 7.3) % 1); // not everybody is the same height
  root.scale.setScalar(SIZE);

  // the soft shadow straight under him
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.15), new THREE.MeshBasicMaterial({ map: blobTex(), transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0.12, 0.011, 0);
  root.add(shadow);

  /* the body: the model if it is here, else the simple one until it comes */
  const model = playerModel();
  let body: Body = model ? modelBody(model, kit, opts.number, root, helmet, boots) : simpleBody(kit, opts.number, root, helmet, boots);
  if (!model) {
    // the view disposes the scene's materials when it closes: then he no longer waits
    const cancel = whenPlayerModel(m => {
      steel.removeEventListener("dispose", cancel);
      body.remove();
      body = modelBody(m, kit, opts.number, root, helmet, boots);
      update(last);
      opts.onReady?.();
    });
    steel.addEventListener("dispose", cancel);
  }

  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const PERIOD = 1.6;
  let holder = opts.holder, last = 0, gait = newGait(), look = { yaw: 0, pitch: GAZE.rest };
  // per-player scratch, reused every frame
  const heel = v(0, 0, 0), top = v(0, 0, 0), low = v(0, 0, 0), foot: Foot = { x: 0, lift: 0, z: 0, yaw: 0 };
  const frame: Frame = { hipY: 0, roll: 0, ankle: [v(0, 0, 0), v(0, 0, 0)], yaw: [0, 0], hand: [top, low], look: [0, 0] };

  /** Pose him at stride clock t: the legs in `g`'s gait (lib/gait), the head where `l` looks
      (lib/gaze: yaw from his heading, pitch). Without them, the last ones. */
  function update(t: number, g: Gait = gait, l: { yaw: number; pitch: number } = look) {
    last = t; gait = g; look = l;
    const ph = (t / PERIOD) * Math.PI * 2 + opts.phase;
    const { hipY, roll } = gaitBody(g, ph);
    frame.hipY = hipY;
    frame.roll = roll;

    // legs: strides, crossovers or standing ready, blended; the skates on the ice under the ankles
    for (let i = 0; i < 2; i++) {
      footAt(g, i ? 1 : -1, ph, foot);
      frame.ankle[i].set(foot.x, foot.lift + 0.15, foot.z);
      frame.yaw[i] = foot.yaw;
      skates[i].position.set(foot.x, foot.lift, foot.z);
      skates[i].rotation.y = foot.yaw;
    }
    frame.look[0] = l.yaw;
    frame.look[1] = l.pitch - GAZE.rest;

    // club: blade on the ice ahead (at the ball for the ball carrier), swaying a little
    const sweep = holder ? 0.18 * Math.sin(ph * 2) : 0.05 * Math.sin(ph);
    // the club's reach is in metres on the ice whatever his size, so the blade meets the ball
    heel.set(holder ? 0.95 : 0.75, 0.006, 0.12 + sweep).divideScalar(SIZE);
    top.set(0.28, hipY + 0.28, -0.12);
    stick.place(top, heel, low, 0.42); // the lower hand on the shaft

    body.pose(frame);
  }
  update(0);
  /** The ball carrier holds the club further out, at the ball. */
  const setHolder = (h: boolean) => { holder = h; };
  return { root, update, setHolder };
}
