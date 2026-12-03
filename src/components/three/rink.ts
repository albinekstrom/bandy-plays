/* What is on the ice whatever the surroundings: the painted lines, the two goal cages
   with their nets, and the ball. Sizes come from the play's sport. Units are metres;
   x along the rink, z across it (the 2D y), y up. */
import * as THREE from "three";
import { dashes, type Sport } from "@/lib/sports";
import { at, Beams, canvasTex, merge, v3 } from "./common";

const LINE = 0xc7222b, POST = 0xc8281e, BALL = 0xe6007e;
export const BALL_R = 0.055; // a real ball is 3 cm; this one has to be seen from across the rink

/** The outline and the sport's markings as one mesh of paint in the ice. */
function lines(sport: Sport) {
  const L = sport.length, W = sport.width, lw = 0.12;
  const flat = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
  const parts: THREE.BufferGeometry[] = [];
  const put = (geo: THREE.BufferGeometry, x: number, z: number, turn = 0) => {
    // the plane's local angle a lies at rink angle -a once laid flat
    geo.applyMatrix4(new THREE.Matrix4().makeRotationZ(turn)).applyMatrix4(flat).applyMatrix4(new THREE.Matrix4().makeTranslation(x, 0, z));
    parts.push(geo);
  };
  put(new THREE.PlaneGeometry(L, lw), L / 2, 0);
  put(new THREE.PlaneGeometry(L, lw), L / 2, W);
  put(new THREE.PlaneGeometry(lw, W), 0, W / 2);
  put(new THREE.PlaneGeometry(lw, W), L, W / 2);
  for (const m of sport.markings) {
    if (m.kind === "line") {
      for (const [[x1, y1], [x2, y2]] of dashes(m)) {
        put(new THREE.PlaneGeometry(Math.hypot(x2 - x1, y2 - y1), lw), (x1 + x2) / 2, (y1 + y2) / 2, -Math.atan2(y2 - y1, x2 - x1));
      }
    } else if (m.kind === "dot") {
      put(new THREE.CircleGeometry(Math.min(m.r, 0.1), 24), m.at[0], m.at[1]); // drawn large on the board; a real spot is small
    } else if (!m.flat) {
      const a = m.from ?? 0, b = m.to ?? Math.PI * 2;
      put(new THREE.RingGeometry(m.r - lw / 2, m.r + lw / 2, 96, 1, -b, b - a), m.at[0], m.at[1]);
    }
  }
  // lit like the ice around it (so a shadow crosses a line too), and a little see-through:
  // the paint lies under the surface
  const mesh = new THREE.Mesh(merge(parts), new THREE.MeshLambertMaterial({
    color: LINE, transparent: true, opacity: 0.86, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  mesh.position.y = 0.006;
  mesh.receiveShadow = true;
  return mesh;
}

/** Knotted net as a see-through grid, repeated every two meshes. */
export const netTex = () => {
  const t = canvasTex(64, 64, g => {
    g.strokeStyle = "rgba(244,247,250,0.95)"; g.lineWidth = 5;
    for (const k of [0, 32, 64]) { g.beginPath(); g.moveTo(k, 0); g.lineTo(k, 64); g.moveTo(0, k); g.lineTo(64, k); g.stroke(); }
  }, [1, 1]);
  t.anisotropy = 8;
  return t;
};

/** Both cages: red posts and crossbar, a frame that slopes back down to the ice, net on top, back and sides. */
function goals(sport: Sport) {
  const L = sport.length, MID = sport.width / 2, { width: gw, height: gh, net: deep } = sport.goal;
  const top = deep * 0.5, MESH = 0.13; // depth at the crossbar; one texture tile in metres
  const bars = new Beams();
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const quad = (p: THREE.Vector3[]) => {
    const n = pos.length / 3, du = p[0].distanceTo(p[1]) / MESH, dv = p[1].distanceTo(p[2]) / MESH;
    for (const q of p) pos.push(q.x, q.y, q.z);
    uv.push(0, 0, du, 0, du, dv, 0, dv);
    idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
  };
  for (const [x, s] of [[0, -1], [L, 1]]) {
    const z0 = MID - gw / 2, z1 = MID + gw / 2, xt = x + s * top, xb = x + s * deep;
    const r = 0.04;
    bars.add(v3(x, 0, z0), v3(x, gh, z0), r); bars.add(v3(x, 0, z1), v3(x, gh, z1), r);
    bars.add(v3(x, gh, z0 - r), v3(x, gh, z1 + r), r);
    for (const z of [z0, z1]) {
      bars.add(v3(x, gh, z), v3(xt, gh, z), 0.02);
      bars.add(v3(xt, gh, z), v3(xb, 0.02, z), 0.02);
      bars.add(v3(x, 0.02, z), v3(xb, 0.02, z), 0.02);
    }
    bars.add(v3(xt, gh, z0), v3(xt, gh, z1), 0.02);
    bars.add(v3(xb, 0.02, z0), v3(xb, 0.02, z1), 0.02);
    quad([v3(x, gh, z0), v3(x, gh, z1), v3(xt, gh, z1), v3(xt, gh, z0)]);       // roof
    quad([v3(xt, gh, z0), v3(xt, gh, z1), v3(xb, 0, z1), v3(xb, 0, z0)]);       // back
    for (const z of [z0, z1]) quad([v3(x, 0, z), v3(x, gh, z), v3(xt, gh, z), v3(xb, 0, z)]); // sides
  }
  const frame = bars.mesh(new THREE.MeshStandardMaterial({ color: POST, roughness: 0.4, metalness: 0.1 }));
  frame.castShadow = true;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const net = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: netTex(), transparent: true, depthWrite: false, side: THREE.DoubleSide, color: 0xdfe5ea }));
  return [frame, net];
}

export function buildRink(scene: THREE.Scene, sport: Sport) {
  scene.add(lines(sport), ...goals(sport));
}

/** The ball with a small dark patch under it, so its height reads in a lob. */
export function buildBall(scene: THREE.Scene) {
  const ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 20, 14), new THREE.MeshStandardMaterial({ color: BALL, emissive: 0x4a0028, roughness: 0.45 }));
  ball.castShadow = true;
  const tex = canvasTex(32, 32, g => {
    const grd = g.createRadialGradient(16, 16, 1, 16, 16, 16);
    grd.addColorStop(0, "rgba(10,20,30,.5)"); grd.addColorStop(1, "rgba(10,20,30,0)");
    g.fillStyle = grd; g.fillRect(0, 0, 32, 32);
  });
  const patch = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  patch.geometry.applyMatrix4(at(0, 0, 0, 0, -Math.PI / 2));
  scene.add(ball, patch);
  /** Put the ball at (x, z) on the ice, `up` metres in the air. */
  return (x: number, z: number, up: number) => {
    ball.position.set(x, BALL_R + up, z);
    patch.position.set(x, 0.012, z);
    (patch.material as THREE.MeshBasicMaterial).opacity = 1 / (1 + up * 1.5);
  };
}
