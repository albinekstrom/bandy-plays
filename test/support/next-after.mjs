// For tests only: next/server outside a request. after() runs its work at once (there is no
// response to wait for) and connection() has nothing to wait for; the real ones throw there.
// The rest is next/server itself. Installed by a test with a module hook (as next-request.mjs).
import { createRequire } from "node:module";

const real = createRequire(import.meta.url)("next/server");
export const { NextResponse, NextRequest, userAgent } = real;
export function after(fn) {
  void Promise.resolve().then(typeof fn === "function" ? fn : () => fn);
}
export async function connection() {}
