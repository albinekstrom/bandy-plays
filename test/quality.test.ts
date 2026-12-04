import { test } from "node:test";
import assert from "node:assert/strict";
import { FRAMES, FrameCheck, PIXELS, pickTier, pixelRatio } from "../src/lib/quality";

test("quality: picked from the device", () => {
  assert.equal(pickTier({ cores: 12, memory: 8, gpu: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)", maxTexture: 16384 }), "high");
  assert.equal(pickTier({ cores: 8, gpu: "ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)" }), "high");
  assert.equal(pickTier({ cores: 8, touch: true }), "medium");
  assert.equal(pickTier({ cores: 4, memory: 8 }), "medium");
  assert.equal(pickTier({ cores: 8, gpu: "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)" }), "medium");
  assert.equal(pickTier({ cores: 8, gpu: "ANGLE (Intel, Intel(R) HD Graphics 4000 Direct3D11 vs_5_0 ps_5_0, D3D11)" }), "low");
  assert.equal(pickTier({ cores: 8, gpu: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)" }), "low");
  assert.equal(pickTier({ cores: 2 }), "low");
  assert.equal(pickTier({ memory: 2 }), "low");
  assert.equal(pickTier({ maxTexture: 2048 }), "low");
  assert.equal(pickTier({}), "high");
});

test("quality: the drawing buffer stays within each tier's pixel budget", () => {
  for (const t of ["low", "medium", "high"] as const) {
    for (const [w, h, dpr] of [[3840, 2160, 2], [2560, 1440, 2], [1440, 900, 2], [390, 844, 3]]) {
      const r = pixelRatio(t, dpr, w, h);
      assert.ok(r <= PIXELS[t].ratio && r <= dpr);
      assert.ok(w * h * r * r <= PIXELS[t].budget * 1.001 || r === 0.5, `${t} ${w}x${h}: ${r}`);
    }
  }
  assert.equal(pixelRatio("low", 2, 390, 844), 1);
  assert.equal(pixelRatio("high", 1, 1440, 900), 1);
});

test("quality: slow frames after the warm-up drop a tier, once", () => {
  const slow = new FrameCheck();
  let hits = 0;
  for (let i = 0; i < FRAMES.warmup + FRAMES.count + 50; i++) if (slow.add(i < FRAMES.warmup ? 500 : 70)) hits++;
  assert.equal(hits, 1);
  const fast = new FrameCheck();
  for (let i = 0; i < FRAMES.warmup + FRAMES.count; i++) assert.equal(fast.add(i < FRAMES.warmup ? 500 : 17), false);
});
