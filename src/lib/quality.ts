/* How much the 3D view asks of the device: picked from what the browser tells about it, then
   lowered once if frames come too slowly. Pure; the view (three/quality) applies it.
   high: shadows, the ice's mirror, antialiasing, up to 1.75 device pixels per CSS pixel.
   medium: no shadow maps, a smaller mirror (phones and tablets, modest computers).
   low: no mirror, no antialiasing, one pixel per CSS pixel, far players posed less often. */

export type Tier = "low" | "medium" | "high";
export const TIERS: Tier[] = ["low", "medium", "high"];

export const lower = (a: Tier, b: Tier): Tier => (TIERS.indexOf(a) <= TIERS.indexOf(b) ? a : b);
export const below = (t: Tier): Tier => TIERS[Math.max(0, TIERS.indexOf(t) - 1)];

export interface Hints {
  /** navigator.hardwareConcurrency, navigator.deviceMemory (GB; Chrome only). */
  cores?: number; memory?: number;
  /** A touch screen, or a screen under 600 px on its short side. */
  touch?: boolean;
  /** The GPU as WebGL names it, and its largest texture. */
  gpu?: string; maxTexture?: number;
}

/* software rendering, and integrated GPUs from before ~2015 */
const SLOW_GPU = /swiftshader|llvmpipe|softpipe|software|basic render|\bGMA\b|HD Graphics( [2-5]\d{3})?\b(?! [6-9])|Mali-[4T]|Adreno \(TM\) [2-4]\d\d|PowerVR SGX/i;
const MODEST_GPU = /intel|mali|adreno|powervr|videocore/i;

export function pickTier(h: Hints): Tier {
  let t: Tier = "high";
  const cap = (x: Tier) => { t = lower(t, x); };
  if (h.touch) cap("medium");
  if (h.cores && h.cores <= 2) cap("low"); else if (h.cores && h.cores <= 4) cap("medium");
  if (h.memory && h.memory <= 2) cap("low"); else if (h.memory && h.memory <= 4) cap("medium");
  if (h.maxTexture && h.maxTexture < 4096) cap("low"); else if (h.maxTexture && h.maxTexture < 8192) cap("medium");
  if (h.gpu && SLOW_GPU.test(h.gpu)) cap("low"); else if (h.gpu && MODEST_GPU.test(h.gpu)) cap("medium");
  return t;
}

/** Pixels per CSS pixel and the most drawing-buffer pixels for a tier: a big screen never gets
    a buffer the GPU can't hold (a 4K screen at 1.75 would be ~25 M pixels). */
export const PIXELS: Record<Tier, { ratio: number; budget: number }> = {
  high: { ratio: 1.75, budget: 4.2e6 },
  medium: { ratio: 1.5, budget: 2.6e6 },
  low: { ratio: 1, budget: 1.3e6 },
};
export function pixelRatio(t: Tier, dpr: number, w: number, h: number) {
  const { ratio, budget } = PIXELS[t];
  return Math.max(0.5, Math.min(ratio, dpr || 1, Math.sqrt(budget / Math.max(1, w * h))));
}

/** The frame check: rendered frames' intervals (ms) after a warm-up. Too slow: one tier down. */
export const FRAMES = { warmup: 20, count: 40, slow: 50 };
export class FrameCheck {
  private seen = 0;
  private times: number[] = [];
  done = false;
  /** A rendered frame `ms` after the one before it (also rendered). Returns true once, when
      the frames are too slow. */
  add(ms: number): boolean {
    if (this.done) return false;
    if (++this.seen <= FRAMES.warmup) return false;
    this.times.push(ms);
    if (this.times.length < FRAMES.count) return false;
    this.done = true;
    const sorted = this.times.slice().sort((a, b) => a - b);
    return sorted[sorted.length >> 1] > FRAMES.slow;
  }
}
