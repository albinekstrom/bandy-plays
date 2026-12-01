/* The super-admin's second factor (TOTP). Pure apart from env and node:crypto, so it can
   be tested without a request; cookies are read and written by the callers.

   - Config: SUPER_ADMIN names the account, SUPER_ADMIN_TOTP holds its base32 secret.
     Without a valid secret nobody is super-admin, except in local dev (NODE_ENV not
     production) with SUPER_ADMIN_TOTP unset: then no code is asked (warned once).
   - Pending cookie (PENDING_COOKIE), "<name>.<exp>.<version>.<hmac>", 5 min: the password
     was right, the code is still due. Bound to the account's session_version.
   - Verified flag (VERIFIED_COOKIE): HMAC over the exact session cookie and a hash of the
     TOTP secret. A separate cookie, so the session format (and every old 3-/4-part cookie)
     is untouched; it is only valid next to the session it was made for, so it can't be
     moved to another session, and rotating SUPER_ADMIN_TOTP ends it. */
import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { totpKey } from "./totp";

export const PENDING_COOKIE = "bp_2fa_pending";
export const VERIFIED_COOKIE = "bp_2fa";
export const PENDING_MAX_AGE = 5 * 60;

/** name: the super-admin account. key: its TOTP key, or null = local dev without a code. */
export type SuperAdminConfig = { name: string; key: Buffer | null } | null;

let warned = false;
export function superAdminConfig(env: Record<string, string | undefined> = process.env): SuperAdminConfig {
  const name = env.SUPER_ADMIN?.trim().toLowerCase();
  if (!name) return null;
  const raw = env.SUPER_ADMIN_TOTP?.trim();
  if (raw) {
    const key = totpKey(raw);
    if (!key && !warned) { warned = true; console.error("SUPER_ADMIN_TOTP is not valid base32 of 128+ bits: nobody is super-admin"); }
    return key ? { name, key } : null;
  }
  if (env.NODE_ENV === "production") return null;
  if (!warned) { warned = true; console.warn("SUPER_ADMIN_TOTP is unset: super-admin without a code (local dev only)"); }
  return { name, key: null };
}

/** Does this password login need the code step? Only the super-admin, and only with a secret. */
export const needsSecondFactor = (name: string, cfg: SuperAdminConfig) => !!cfg?.key && name === cfg.name;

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

const keyId = (key: Uint8Array) => createHash("sha256").update(key).digest("hex");

/** The verified flag for this exact session cookie. */
export const verifiedFlag = (session: string, key: Uint8Array) => mac(`2fa-ok:${keyId(key)}:${session}`);

export function flagOk(session: string | undefined, flag: string | undefined, key: Uint8Array) {
  return !!session && !!flag && equal(flag, verifiedFlag(session, key));
}

/** The super-admin check without a request: `me` from currentUser() (version already
    checked), `session`/`flag` the two cookies. */
export function superAdminOk(cfg: SuperAdminConfig, me: { name: string; role: string } | null, session: string | undefined, flag: string | undefined) {
  if (!cfg || !me || me.role === "team" || me.name.toLowerCase() !== cfg.name) return false;
  if (!cfg.key) return true; // local dev without SUPER_ADMIN_TOTP (superAdminConfig warned)
  return flagOk(session, flag, cfg.key);
}
