/* Request bodies with a size cap, read before any parsing. */

/** Largest play save accepted (the PUT body: name + play data). A 7-step play with 41 arrows
    is 23 kB; an extreme one (105 steps with variants, all 11 players running in every step)
    is about 450 kB (test/security.test.ts). Under Vercel's 4.5 MB request limit, so an
    oversized save gets a clear 413 instead of junk being kept forever. */
export const MAX_PLAY_BYTES = 2 * 1024 * 1024;

/** The body as text, or null when it is (or says it is) larger than `max` bytes. Stops
    reading as soon as the cap is passed. */
export async function readCapped(req: Request, max: number): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The text as a JSON object, or null (not JSON, or not an object). */
export function jsonObject(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch { return null; }
}
