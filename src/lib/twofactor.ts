/* The pending step of a login with two-factor (a trainer's own, mfa.ts). Pure apart from env
   and node:crypto, so it can be tested without a request; cookies are read and written by
   the callers.

   - Pending cookie (PENDING_COOKIE), "<name>.<exp>.<version>.<hmac>", 5 min: the password
     was right, the code is still due. Bound to the account's session_version.
   The operator's sign-in at /platform is separate (platform.ts). */
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

export const PENDING_COOKIE = "bp_2fa_pending";
export const PENDING_MAX_AGE = 5 * 60;

function mac(msg: string) {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must be set (32+ chars)");
  return createHmac("sha256", secret).update(msg).digest("hex");
}
function equal(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function makePending(name: string, version: number, ms = Date.now()) {
  const body = `${name}.${Math.floor(ms / 1000) + PENDING_MAX_AGE}.${version}`;
  return `${body}.${mac("2fa-pending:" + body)}`;
}

export function checkPending(token: string | undefined, ms = Date.now()): { name: string; version: number } | null {
  const parts = token?.split(".") ?? [];
  if (parts.length !== 4) return null;
  const [name, exp, ver, sig] = parts;
  if (!name || !/^\d+$/.test(exp) || !/^\d+$/.test(ver) || Number(exp) < ms / 1000) return null;
  return equal(sig, mac(`2fa-pending:${name}.${exp}.${ver}`)) ? { name, version: Number(ver) } : null;
}
