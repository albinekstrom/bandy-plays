/* Builds public/media/models/player.glb, the 3D view's skater, from Quaternius' Universal Base
   Characters (CC0, https://quaternius.com):

     npx tsx scripts/build-player-model.mts "<…>/Universal Base Characters[Standard]" public/media/models/player.glb

   Takes the male body and its eyes (no hair: everybody wears a helmet), simplifies it,
   and splits the body in two: the head (its own texture, cropped to the face) and the kit.
   The kit's UVs point into a texture each player paints at runtime (kitlayout.ts): the
   shirt unwrapped round the body with room for a number on the back, the other parts as
   strips. The cloth is smoothed (no muscles through the shirt), its hems put on level
   lines and pushed out a little from the skin, the pants most. No animations: player.ts
   poses the bones itself. Quantized (KHR_mesh_quantization, which GLTFLoader reads without a
   decoder: the site's CSP allows no WebAssembly). The source files stay out of the repo; see
   public/media/models/CREDITS.md. */
import fs from "node:fs/promises";
import path from "node:path";
import { NodeIO, type Document, type Primitive } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, prune, quantize, simplify, weld } from "@gltf-transform/functions";
import { MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
import { REGION, SHIRT_MARGIN, SHIRT_U, stripU } from "../src/components/three/kitlayout";

const [src, out] = process.argv.slice(2);
if (!src || !out) throw new Error("usage: build-player-model.mts <Universal Base Characters dir> <out.glb>");
const DIR = path.join(src, "Base Characters", "Godot - UE");

const BODY_TRIS = 5200; // the eyes are simplified by the same ratio
/** Metres the cloth stands off the skin, per region. */
const PUSH = [0, 0.016, 0.011, 0.021, 0.007, 0.012, 0.012, 0];
/** Rounds of smoothing on the cloth. */
const SMOOTH = 8;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
await MeshoptSimplifier.ready;
// some textures are named "*_png.png" in the .gltf but "*.png" on disk
const json = JSON.parse(await fs.readFile(path.join(DIR, "Superhero_Male_FullBody.gltf"), "utf8"));
const resources: Record<string, Uint8Array<ArrayBuffer>> = {};
for (const r of [...json.buffers, ...json.images] as { uri: string }[]) {
  const file = await fs.readFile(path.join(DIR, r.uri)).catch(() => fs.readFile(path.join(DIR, r.uri.replace("_png.png", ".png"))));
  resources[r.uri] = new Uint8Array(file);
}
const doc: Document = await io.readJSON({ json, resources });
const root = doc.getRoot();

// no eyebrows (under the helmet)
for (const n of root.listNodes()) if (n.getName() === "Eyebrows") { n.getMesh()?.dispose(); n.dispose(); }
// only what we use: position, normal, the first UV, the skin
for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
  for (const s of p.listSemantics()) if (!["POSITION", "NORMAL", "TEXCOORD_0", "JOINTS_0", "WEIGHTS_0"].includes(s)) p.setAttribute(s, null);
}
const bodyNode = root.listNodes().find(n => n.getName() === "SuperHero_Male")!;
const eyesNode = root.listNodes().find(n => n.getName() === "Eyes")!;
const body = bodyNode.getMesh()!.listPrimitives()[0];
const before = body.getIndices()!.getCount() / 3;
await doc.transform(weld());
const ratioFor = (p: Primitive, tris: number) => tris / (p.getIndices()!.getCount() / 3);
await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: ratioFor(body, BODY_TRIS), error: 0.01 }));
console.log(`body: ${before} -> ${body.getIndices()!.getCount() / 3} triangles`);

/* ---------- the skeleton at rest ---------- */
const skin = bodyNode.getSkin()!;
const joints = skin.listJoints();
const jointName = joints.map(j => j.getName());
const at = (name: string) => joints.find(j => j.getName() === name)!.getWorldTranslation();
const pelvis = at("pelvis"), calf = at("calf_l"), foot = at("foot_l"), upper = at("upperarm_l"), hand = at("hand_l"), head = at("Head");
const HEM = pelvis[1] + 0.06, SHORTS_END = calf[1] + 0.03, BOOT_TOP = foot[1] + 0.1;
const WRIST = Math.abs(hand[0]) - 0.05, SHOULDER = Math.abs(upper[0]);
const COLLAR = head[1] - 0.06;

function regionOf(bone: string, p: number[]) {
  const [x, y] = p;
  if (bone === "Head") return REGION.skin;
  if (bone === "neck_01") return REGION.neck;
  if (/^(hand|index|middle|ring|pinky|thumb)_/.test(bone)) return REGION.glove;
  if (bone.startsWith("lowerarm")) return Math.abs(x) > WRIST ? REGION.glove : REGION.sleeve;
  if (bone.startsWith("upperarm")) return REGION.sleeve;
  if (bone.startsWith("clavicle")) return REGION.shirt;
  // the trunk and legs by height alone, so every hem is one level line
  return y > HEM ? REGION.shirt : y > SHORTS_END ? REGION.shorts : y > BOOT_TOP ? REGION.socks : REGION.boot;
}

/* ---------- split the body: head and kit ---------- */
const POS = body.getAttribute("POSITION")!, NOR = body.getAttribute("NORMAL")!, UV = body.getAttribute("TEXCOORD_0")!;
const JOI = body.getAttribute("JOINTS_0")!, WEI = body.getAttribute("WEIGHTS_0")!;
const idx = body.getIndices()!.getArray()!;
const n = POS.getCount(), T = idx.length / 3;
const vreg = new Uint8Array(n), headBone = new Uint8Array(n), vbone: string[] = [];
const p3: number[] = [], j4: number[] = [], w4: number[] = [];
let zc = 0, zn = 0;
for (let i = 0; i < n; i++) {
  POS.getElement(i, p3); JOI.getElement(i, j4); WEI.getElement(i, w4);
  let best = 0;
  for (let k = 1; k < 4; k++) if (w4[k] > w4[best]) best = k;
  vbone[i] = jointName[j4[best]];
  vreg[i] = regionOf(vbone[i], p3);
  headBone[i] = vbone[i] === "Head" ? 1 : 0;
  if (vreg[i] === REGION.shirt) { zc += p3[2]; zn++; }
}
zc /= zn;

/* Vertices at the same place (split by the texture's seams) move together: "spots". */
const spot = new Uint32Array(n), spots = new Map<string, number>();
for (let i = 0; i < n; i++) {
  POS.getElement(i, p3);
  const key = p3.map(v => v.toFixed(5)).join();
  if (!spots.has(key)) spots.set(key, spots.size);
  spot[i] = spots.get(key)!;
}
const S = spots.size;
const P = new Float64Array(S * 3), N = new Float64Array(S * 3);
for (let i = 0; i < n; i++) { POS.getElement(i, p3); NOR.getElement(i, w4); for (let r = 0; r < 3; r++) { P[spot[i] * 3 + r] = p3[r]; N[spot[i] * 3 + r] = w4[r]; } }

/* One part per triangle, the most common of its corners', so no triangle blends two parts
   of the texture (the face's edge counts as neck). A corner on the wrong side of a hem is
   then on the hem, and is moved onto it below. */
const treg = new Uint8Array(T);
for (let t = 0; t < T; t++) {
  const tri = [idx[3 * t], idx[3 * t + 1], idx[3 * t + 2]];
  const regs = tri.map(i => vreg[i]);
  if (regs.every(r => r === REGION.skin)) { treg[t] = REGION.skin; continue; }
  const counts = new Map<number, number>();
  for (const r of regs) { const rr = r === REGION.skin ? REGION.neck : r; counts.set(rr, (counts.get(rr) ?? 0) + 1); }
  treg[t] = [...counts].sort((a, b) => b[1] - a[1])[0][0];
}
// the parts round each spot, and its neighbours
const around: Set<number>[] = Array.from({ length: S }, () => new Set());
const near: Set<number>[] = Array.from({ length: S }, () => new Set());
for (let t = 0; t < T; t++) {
  const s = [spot[idx[3 * t]], spot[idx[3 * t + 1]], spot[idx[3 * t + 2]]];
  for (let k = 0; k < 3; k++) { around[s[k]].add(treg[t]); near[s[k]].add(s[(k + 1) % 3]); near[s[k]].add(s[(k + 2) % 3]); }
}

/* Cloth hides the muscles: smooth the shirt, pants, sleeves and socks (Taubin: no shrinking),
   never where they meet the head, gloves or boots. */
const CLOTH = new Set<number>([REGION.shirt, REGION.shorts, REGION.sleeve, REGION.socks]);
const free = Array.from({ length: S }, (_, s) => [...around[s]].every(r => CLOTH.has(r)));
const tmp = new Float64Array(S * 3);
for (let it = 0; it < 2 * SMOOTH; it++) {
  const f = it % 2 ? -0.53 : 0.5;
  for (let s = 0; s < S; s++) {
    for (let r = 0; r < 3; r++) tmp[s * 3 + r] = P[s * 3 + r];
    if (!free[s] || !near[s].size) continue;
    for (let r = 0; r < 3; r++) {
      let avg = 0;
      for (const o of near[s]) avg += P[o * 3 + r];
      avg /= near[s].size;
      tmp[s * 3 + r] = P[s * 3 + r] + f * (avg - P[s * 3 + r]);
    }
  }
  P.set(tmp);
}

/* Cloth off the skin: each spot by the mean of the parts round it, so no cracks open. */
for (let s = 0; s < S; s++) {
  const push = [...around[s]].reduce((sum, r) => sum + PUSH[r], 0) / around[s].size;
  for (let r = 0; r < 3; r++) P[s * 3 + r] += N[s * 3 + r] * push;
}

/* Straight hems: a spot between two parts that meet at a height (or, on the arms, at a
   reach) is put exactly there. */
// (its own part counts too: a corner that only touches triangles of the other part)
for (let i = 0; i < n; i++) around[spot[i]].add(vreg[i]);
const has = (s: number, a: number, b: number) => around[s].has(a) && around[s].has(b);
for (let s = 0; s < S; s++) {
  if (has(s, REGION.shirt, REGION.shorts)) P[s * 3 + 1] = HEM;
  else if (has(s, REGION.shorts, REGION.socks)) P[s * 3 + 1] = SHORTS_END;
  else if (has(s, REGION.socks, REGION.boot)) P[s * 3 + 1] = BOOT_TOP;
  else if (has(s, REGION.sleeve, REGION.glove)) P[s * 3] = Math.sign(P[s * 3]) * WRIST;
}

/** Shirt: angle round the trunk (0 at the back, the seam at the front), height from the collar. */
const shirtU = (p: ArrayLike<number>) => SHIRT_U * (Math.atan2(-p[0], -(p[2] - zc)) / (2 * Math.PI) + 0.5);
const shirtV = (p: ArrayLike<number>) => Math.min(1, Math.max(0, (COLLAR - p[1]) / (COLLAR - HEM)));
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const stripUV = (r: number, p: ArrayLike<number>) => {
  const t =
    r === REGION.sleeve ? (Math.abs(p[0]) - SHOULDER) / (WRIST - SHOULDER) :
    r === REGION.shorts ? (HEM - p[1]) / (HEM - SHORTS_END) :
    r === REGION.socks ? (SHORTS_END - p[1]) / (SHORTS_END - BOOT_TOP) : 0.5;
  return [stripU(r), clamp01(t)];
};

/** The face, scalp and ears lie in the body texture's top-left corner (FACE wide and high):
    that part becomes the head's texture. The few vertices mapped elsewhere (inside the
    mouth) get the cheek. */
const FACE = [0.5, 0.56], CHEEK = [0.08, 0.2];
const faceUV = (uv: number[]) => (uv[0] > FACE[0] || uv[1] > FACE[1] ? CHEEK : uv).map((v, r) => v / FACE[r]);

interface Out { pos: number[]; nor: number[]; uv: number[]; joi: number[]; wei: number[]; idx: number[]; map: Map<number, number> }
const fresh = (): Out => ({ pos: [], nor: [], uv: [], joi: [], wei: [], idx: [], map: new Map() });
const headOut = fresh(), kitOut = fresh();
const n3: number[] = [], u2: number[] = [];
const at3 = (s: number) => P.subarray(s * 3, s * 3 + 3);
/** Vertex i (once per `key`) with the texture coordinate `uv` gives for its place. */
function vertex(o: Out, i: number, key: number, uv: (p: ArrayLike<number>) => number[]) {
  let k = key >= 0 ? o.map.get(key) : undefined;
  if (k !== undefined) return k;
  k = o.pos.length / 3;
  if (key >= 0) o.map.set(key, k);
  NOR.getElement(i, n3); JOI.getElement(i, j4); WEI.getElement(i, w4);
  const p = at3(spot[i]);
  o.pos.push(p[0], p[1], p[2]);
  o.nor.push(...n3); o.joi.push(...j4); o.wei.push(...w4);
  o.uv.push(...uv(p));
  return k;
}
let unique = -1;
for (let t = 0; t < T; t++) {
  const tri = [idx[3 * t], idx[3 * t + 1], idx[3 * t + 2]], reg = treg[t];
  if (reg === REGION.skin) {
    for (const i of tri) headOut.idx.push(vertex(headOut, i, i, () => { UV.getElement(i, u2); return faceUV(u2); }));
  } else if (reg === REGION.shirt) {
    const us = tri.map(i => shirtU(at3(spot[i])));
    const wraps = Math.max(...us) - Math.min(...us) > SHIRT_U / 2; // across the seam at the front
    if (wraps) for (let k = 0; k < 3; k++) if (us[k] < SHIRT_U / 2) us[k] += SHIRT_U;
    // round the top of the shoulders the angle swings wildly: one u for the whole triangle
    const flat = Math.max(...us) - Math.min(...us) > 0.12 * SHIRT_U;
    for (let k = 0; k < 3; k++) {
      const i = tri[k], u = flat ? (SHIRT_U + SHIRT_MARGIN) / 2 : us[k]; // plain shirt
      const key = flat ? unique-- : i * 16 + reg * 2 + (wraps && u >= SHIRT_U ? 1 : 0);
      kitOut.idx.push(vertex(kitOut, i, key, p => [u, shirtV(p)]));
    }
  } else {
    for (const i of tri) kitOut.idx.push(vertex(kitOut, i, i * 16 + reg * 2, p => stripUV(reg, p)));
  }
}

const headBox = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };

/* the head's bounds in the Head bone's frame: skater.ts sizes the helmet from them */
{
  const ibm = skin.getInverseBindMatrices()!;
  const m: number[] = [];
  ibm.getElement(jointName.indexOf("Head"), m);
  for (let i = 0; i < n; i++) {
    if (!headBone[i]) continue;
    POS.getElement(i, p3);
    const q = [0, 1, 2].map(r => m[r] * p3[0] + m[4 + r] * p3[1] + m[8 + r] * p3[2] + m[12 + r]);
    for (let r = 0; r < 3; r++) { headBox.min[r] = Math.min(headBox.min[r], q[r]); headBox.max[r] = Math.max(headBox.max[r], q[r]); }
  }
  joints[jointName.indexOf("Head")].setExtras({ box: [...headBox.min, ...headBox.max].map(v => +v.toFixed(4)) });
}

const buffer = root.listBuffers()[0];
const acc = (type: "VEC2" | "VEC3" | "VEC4", data: number[], kind: "f" | "u16") =>
  doc.createAccessor().setType(type).setBuffer(buffer).setArray(kind === "f" ? new Float32Array(data) : new Uint16Array(data));
function prim(o: Out, material: ReturnType<Document["createMaterial"]>) {
  return doc.createPrimitive()
    .setAttribute("POSITION", acc("VEC3", o.pos, "f"))
    .setAttribute("NORMAL", acc("VEC3", o.nor, "f"))
    .setAttribute("TEXCOORD_0", acc("VEC2", o.uv, "f"))
    .setAttribute("JOINTS_0", acc("VEC4", o.joi, "u16"))
    .setAttribute("WEIGHTS_0", acc("VEC4", o.wei, "f"))
    .setIndices(doc.createAccessor().setType("SCALAR").setBuffer(buffer).setArray(new Uint16Array(o.idx)))
    .setMaterial(material);
}

/* ---------- materials and textures ---------- */
const bodyMat = body.getMaterial()!;
const baseImage = bodyMat.getBaseColorTexture()!.getImage()!;
const meta = await sharp(baseImage).metadata();
const width = Math.round(meta.width! * FACE[0]), height = Math.round(meta.height! * FACE[1]);
const face = await sharp(baseImage).extract({ left: 0, top: 0, width, height }).resize(256, 256).jpeg({ quality: 84 }).toBuffer();

const skinMat = doc.createMaterial("skin").setRoughnessFactor(0.62).setMetallicFactor(0)
  .setBaseColorTexture(doc.createTexture("face").setImage(new Uint8Array(face)).setMimeType("image/jpeg"));
// the neck is painted in the face's skin colour: the middle of the cheek
const { data: cheek } = await sharp(face).extract({ left: Math.round((256 * CHEEK[0]) / FACE[0]) - 8, top: Math.round((256 * CHEEK[1]) / FACE[1]) - 8, width: 16, height: 16 }).resize(1, 1).raw().toBuffer({ resolveWithObject: true });
// the shirt's size in metres (round the chest, collar to hem), so the number is not stretched
let rad = 0, rn = 0;
for (let i = 0; i < n; i++) {
  if (vreg[i] !== REGION.shirt) continue;
  POS.getElement(i, p3);
  if (p3[1] < COLLAR - 0.3 || p3[1] > COLLAR - 0.15) continue;
  rad += Math.hypot(p3[0], p3[2] - zc); rn++;
}
const shirt = [2 * Math.PI * (rad / rn), COLLAR - HEM].map(v => +v.toFixed(3));
const kitMat = doc.createMaterial("kit").setRoughnessFactor(0.8).setMetallicFactor(0).setExtras({ skin: [...cheek.subarray(0, 3)], shirt });
const mesh = bodyNode.getMesh()!;
mesh.removePrimitive(body);
body.dispose();
mesh.addPrimitive(prim(headOut, skinMat)).addPrimitive(prim(kitOut, kitMat));

// the eyes: a small texture, no normal map
for (const p of eyesNode.getMesh()!.listPrimitives()) {
  const m = p.getMaterial()!;
  const tex = m.getBaseColorTexture()!;
  tex.setImage(new Uint8Array(await sharp(tex.getImage()!).resize(64, 64).jpeg({ quality: 85 }).toBuffer())).setMimeType("image/jpeg");
  m.setNormalTexture(null).setMetallicRoughnessTexture(null).setRoughnessFactor(0.3).setMetallicFactor(0).setDoubleSided(false);
}

eyesNode.setSkin(skin); // one skeleton for both
// keepAttributes: the kit has no texture in the file (it is painted at runtime) but needs its UVs
// one quantization volume for both meshes, so they keep one skin (player.ts binds them to one skeleton)
await doc.transform(prune({ keepAttributes: true }), dedup(), quantize({ quantizationVolume: "scene", quantizeNormal: 8 }));
const glb = await io.writeBinary(doc);
await fs.writeFile(out, glb);
const tris = root.listMeshes().flatMap(m => m.listPrimitives()).reduce((s, p) => s + p.getIndices()!.getCount() / 3, 0);
console.log(`${out}: ${(glb.byteLength / 1024).toFixed(0)} KB, ${tris} triangles (head ${headOut.idx.length / 3}, kit ${kitOut.idx.length / 3}), face crop ${width}x${height}`);
