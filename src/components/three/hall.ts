/* An indoor bandy hall around the rink: steel trusses with light strips under a
   curved roof, corrugated walls, a wooden barrier with boards, stands on one
   long side, corner flags, and shiny ice. Units are metres; x along the rink,
   z across it (the 2D y), y up. Built from code: no photos or downloaded models. */
import * as THREE from "three";
import { netTex } from "./rink";
import { addBoardRing, addCornerFlags, addIce, addKeyLight, addSarg, Beams, boardTexts, canvasTex, clubWord, fitText, type BoardWords, type Env, type Surface, v3 } from "./common";

const WALL = 8, PEAK = 17;            // eaves and ridge height

/** Corrugated sheet metal: soft vertical ridges. */
const corrugated = (repeat: [number, number], base = 198, depth = 9) => canvasTex(64, 8, g => {
  for (let x = 0; x < 64; x++) {
    const v = base + depth * Math.sin((x / 64) * Math.PI * 8);
    g.fillStyle = `rgb(${v},${v + 3},${v + 8})`;
    g.fillRect(x, 0, 1, 8);
  }
}, repeat);

export function buildHall(scene: THREE.Scene, renderer: THREE.WebGLRenderer, surf: Surface, club: string | null, words: BoardWords): Env {
  const L = surf.length, W = surf.width, MIDY = W / 2;
  const X0 = -14, X1 = L + 14;          // hall ends
  const Z0 = -13, Z1 = W + 17;          // hall sides (stands on the far side)
  const roofAt = (z: number) => WALL + (PEAK - WALL) * Math.sin((Math.PI * (z - Z0)) / (Z1 - Z0));
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const steel = new THREE.MeshStandardMaterial({ color: 0xb7bec6, metalness: 0.6, roughness: 0.45 });
  const wood = new THREE.MeshStandardMaterial({ color: 0xd9b77e, roughness: 0.7 });

  /* ---------- ice inside the barrier, concrete floor around it ---------- */
  const BX0 = -5, BX1 = L + 5, BZ0 = -5, BZ1 = W + 5, BH = 1.1;
  const ice = addIce(scene, renderer, BX0, BX1, BZ0, BZ1, { color: 0xf1f6fa, reflect: 0.85, roughness: 0.3 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(X1 - X0, Z1 - Z0), new THREE.MeshLambertMaterial({ color: 0x7f868d }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set((X0 + X1) / 2, -0.02, (Z0 + Z1) / 2);
  scene.add(floor);

  /* ---------- walls ---------- */
  const wallMat = (len: number) =>
    new THREE.MeshStandardMaterial({ map: corrugated([len / 1.2, 1]), roughness: 0.8, side: THREE.DoubleSide });
  for (const z of [Z0, Z1]) {
    const w = new THREE.Mesh(new THREE.PlaneGeometry(X1 - X0, WALL), wallMat(X1 - X0));
    w.position.set((X0 + X1) / 2, WALL / 2, z);
    scene.add(w);
  }
  // end walls follow the roof's curve
  const shape = new THREE.Shape();
  shape.moveTo(Z0, 0);
  for (let i = 0; i <= 40; i++) { const z = Z0 + ((Z1 - Z0) * i) / 40; shape.lineTo(z, roofAt(z)); }
  shape.lineTo(Z1, 0);
  for (const x of [X0, X1]) {
    const geo = new THREE.ShapeGeometry(shape);
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) - Z0) / 1.2, uv.getY(i) / PEAK);
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: corrugated([1, 1]), roughness: 0.8, side: THREE.DoubleSide }));
    m.rotation.y = -Math.PI / 2;
    m.position.x = x;
    scene.add(m);
  }

  /* ---------- roof sheet ---------- */
  const roofGeo = new THREE.PlaneGeometry(X1 - X0, Z1 - Z0, 1, 48);
  const pos = roofGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) + (X0 + X1) / 2, z = -pos.getY(i) + (Z0 + Z1) / 2;
    pos.setXYZ(i, x, roofAt(z) + 0.9, z);
  }
  roofGeo.computeVertexNormals();
  scene.add(new THREE.Mesh(roofGeo, new THREE.MeshStandardMaterial({ map: corrugated([1, (Z1 - Z0) / 0.6], 150, 14), roughness: 0.7, side: THREE.DoubleSide })));

  /* ---------- trusses: arches across the hall, purlins along it ---------- */
  const beams = new Beams();
  const N = 30, frames: number[] = [];
  for (let x = X0 + 2; x <= X1 - 2; x += 7.5) frames.push(x);
  const zs = Array.from({ length: N + 1 }, (_, j) => Z0 + ((Z1 - Z0) * j) / N);
  for (const x of frames) {
    const top = zs.map(z => v(x, roofAt(z) + 0.6, z));
    const bot = zs.map(z => v(x, roofAt(z) - 1.0, z));
    for (let j = 0; j < N; j++) {
      beams.add(top[j], top[j + 1], 0.07);
      beams.add(bot[j], bot[j + 1], 0.07);
      beams.add(j % 2 ? top[j] : bot[j], j % 2 ? bot[j + 1] : top[j + 1], 0.04);
    }
    beams.add(v(x, 0, Z0 + 0.3), top[0], 0.16);   // columns
    beams.add(v(x, 0, Z1 - 0.3), top[N], 0.16);
  }
  for (let j = 2; j < N; j += 3) {
    for (let f = 0; f < frames.length - 1; f++) {
      const z = zs[j];
      beams.add(v(frames[f], roofAt(z) + 0.6, z), v(frames[f + 1], roofAt(z) + 0.6, z), 0.05);
      // diagonal bracing in every other bay
      if (f % 2 === 0) beams.add(v(frames[f], roofAt(z) - 1.0, z), v(frames[f + 1], roofAt(z) + 0.6, z), 0.03);
    }
  }
  scene.add(beams.mesh(steel));

  // light strips under the trusses, in rows along the hall
  const lamp = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 3.2, 3.05), fog: false }); // brighter than white: they glare in the ice
  const lampGeo = new THREE.BoxGeometry(2.4, 0.08, 0.25);
  const lamps: THREE.Matrix4[] = [];
  for (let j = 3; j < N - 1; j += 3) {
    const z = zs[j], y = roofAt(z) - 1.1;
    for (let f = 0; f < frames.length - 1; f++) {
      for (const k of [0.3, 0.7]) lamps.push(new THREE.Matrix4().makeTranslation(frames[f] + (frames[f + 1] - frames[f]) * k, y, z));
    }
  }
  const lampMesh = new THREE.InstancedMesh(lampGeo, lamp, lamps.length);
  lamps.forEach((m, i) => lampMesh.setMatrixAt(i, m));
  scene.add(lampMesh);

  /* ---------- barrier with boards around the ice ---------- */
  addBoardRing(scene, BX0, BX1, BZ0, BZ1, { height: BH, frame: wood, texts: boardTexts(club) });

  /* ---------- wooden stands on the far long side ---------- */
  for (let r = 0; r < 7; r++) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(L - 10, 0.45 * (r + 1) + 1.1, 1.3), wood);
    step.position.set(L / 2, (0.45 * (r + 1) + 1.1) / 2, BZ1 + 1.2 + r * 1.3);
    scene.add(step);
  }

  /* ---------- a painted plinth round the walls, catch nets behind the goals, the clock ---------- */
  {
    const plinth = new THREE.MeshLambertMaterial({ color: 0x33475c });
    for (const [x, z, w, ry] of [[(X0 + X1) / 2, Z0 + 0.06, X1 - X0, 0], [(X0 + X1) / 2, Z1 - 0.06, X1 - X0, Math.PI], [X0 + 0.06, (Z0 + Z1) / 2, Z1 - Z0, Math.PI / 2], [X1 - 0.06, (Z0 + Z1) / 2, Z1 - Z0, -Math.PI / 2]]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, 2.4), plinth);
      m.position.set(x, 1.2, z);
      m.rotation.y = ry;
      scene.add(m);
    }
    const NET_W = Math.min(W - 6, 30), NET_H = 5.5, posts = new Beams();
    const mesh = netTex();
    mesh.repeat.set(NET_W / 0.2, NET_H / 0.2);
    // seen from the ice only: the camera behind the goal stands outside it and looks straight through
    const netMat = new THREE.MeshBasicMaterial({ map: mesh, transparent: true, opacity: 0.5, depthWrite: false });
    for (const x of [BX0 - 0.4, BX1 + 0.4]) {
      const n = new THREE.Mesh(new THREE.PlaneGeometry(NET_W, NET_H), netMat);
      n.position.set(x, BH + NET_H / 2, MIDY);
      n.rotation.y = x < 0 ? Math.PI / 2 : -Math.PI / 2;
      scene.add(n);
      for (const k of [-0.5, 0.5]) posts.add(v(x, 0, MIDY + k * NET_W), v(x, BH + NET_H, MIDY + k * NET_W), 0.05);
    }
    scene.add(posts.mesh(steel));
    const clock = new THREE.Mesh(new THREE.PlaneGeometry(7, 2.2), new THREE.MeshBasicMaterial({ fog: false, map: canvasTex(512, 160, g => {
      g.fillStyle = "#0d1116"; g.fillRect(0, 0, 512, 160);
      g.textAlign = "center"; g.textBaseline = "middle";
      g.fillStyle = "#f4f1ea";
      fitText(g, clubWord(club) ?? words.home, 100, 36, 34, 180); fitText(g, words.away, 412, 36, 34, 180);
      g.fillStyle = "#FFC20E"; g.font = "bold 84px 'Courier New', monospace";
      g.fillText("1", 100, 104); g.fillText("1", 412, 104);
      g.fillStyle = "#ff5a3c"; g.font = "bold 58px 'Courier New', monospace"; g.fillText("38:47", 256, 86);
    }) }));
    clock.position.set(X1 - 0.3, 8.6, MIDY);
    clock.rotation.y = -Math.PI / 2;
    scene.add(clock);
  }

  if (surf.surface.sarg) addSarg(scene, surf);
  if (surf.surface.cornerFlags) addCornerFlags(scene, surf);

  /* ---------- light: rows of lamps under the roof, a little haze in the cold air ---------- */
  scene.background = new THREE.Color(0x8f98a1);
  scene.fog = new THREE.Fog(0xa9b3bd, 110, 420);
  scene.add(new THREE.HemisphereLight(0xf4f7fa, 0xbfcbd6, 1.0)); // the ice throws light back up
  // rows of lamps: a wide, soft-edged shadow that never goes fully dark
  addKeyLight(scene, renderer, v3(0.3, 1, 0.38), surf, 0xfffaf2, 2.8, { soft: 3.5, depth: 0.65 });
  scene.add(new THREE.AmbientLight(0xffffff, 0.2));

  return ice;
}
