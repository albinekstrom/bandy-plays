/* /platform: the service owner's page (trial requests, the audit log). Not part of the
   coaches' app: its own account role, cookie, sign-in and key.

   - Operator: an ordinary row in `users` with role "operator" (OPERATOR), made once by
     `npm run operator:new -- <name>`. SUPER_ADMIN names him, SUPER_ADMIN_TOTP holds the
     base32 TOTP secret. Without a valid secret nobody can sign in (production); in local dev
     with SUPER_ADMIN_TOTP unset no code is asked (warned once). The coaches' app refuses the
     role everywhere (auth.ts), so a coaches' cookie for him shows nothing.
   - Cookie (PLATFORM_COOKIE): "p1.<name>.<exp>.<version>.<hmac>", Path=/platform, HttpOnly,
     SameSite=Strict, Secure when deployed, an absolute 8 h and never renewed (the proxy
     leaves /platform alone). HMAC-SHA256 with a key HKDF'd from AUTH_SECRET for this use
     only, so a coaches' session (HMAC with AUTH_SECRET itself) never verifies here, nor the
     other way round. Bumping the operator's session_version (sign-out does) ends it.
   - Sign-in (signIn): name + password + code, every time; every failure looks the same to
     the caller (the reason goes to the audit log only), the scrypt check runs for any name,
     rate-limited per IP and per name from that IP, each TOTP step works once.
   - A coaches' account that SUPER_ADMIN still names keeps the old env-code step at /login
     (coachEnvKey). */
import "server-only";
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { totpKey, verifyTotp } from "./totp";
import { usersReady, verifyLogin, NAME_RE, OPERATOR, type UserStore } from "./users";
import { gate, LIMITS, STRICT, type Guard } from "./ratelimit";
import type { LogInput } from "./platformlog";

export const PLATFORM_PATH = "/platform";
export const PLATFORM_COOKIE = "lovtac_platform"; // no __Host- prefix: that needs Path=/
export const PLATFORM_MAX_AGE = 8 * 60 * 60;
export const PLATFORM_COOKIE_OPTIONS = {
  httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: PLATFORM_PATH, maxAge: PLATFORM_MAX_AGE,
} as const;

/** name: the operator (SUPER_ADMIN). key: his TOTP key, or null = local dev without a code. */
export type OperatorConfig = { name: string; key: Buffer | null } | null;

let warned = false;
export function operatorConfig(env: Record<string, string | undefined> = process.env): OperatorConfig {
  const name = env.SUPER_ADMIN?.trim().toLowerCase();
  if (!name) return null;
  const raw = env.SUPER_ADMIN_TOTP?.trim();
  if (raw) {
    const key = totpKey(raw);
    if (!key && !warned) { warned = true; console.error("SUPER_ADMIN_TOTP is not valid base32 of 128+ bits: nobody can sign in to /platform"); }
    return key ? { name, key } : null;
  }
  if (env.NODE_ENV === "production") return null;
  if (!warned) { warned = true; console.warn("SUPER_ADMIN_TOTP is unset: /platform without a code (local dev only)"); }
  return { name, key: null };
}

/** The operator's name (SUPER_ADMIN) is never given to anyone else, e.g. through an invite. */
export function reservedName(name: string, env: Record<string, string | undefined> = process.env) {
  const n = env.SUPER_ADMIN?.trim().toLowerCase();
  return !!n && n === name;
}

/** A coaches' account that SUPER_ADMIN names (from before /platform, when the super-admin was
    a trainer) keeps needing the SUPER_ADMIN_TOTP code at /login (the /login/kod step): the
    key to check, or null when no such code is due. The operator never gets here (auth.ts). */
export function coachEnvKey(name: string, cfg: OperatorConfig = operatorConfig()): Buffer | null {
  return cfg?.key && cfg.name === name ? cfg.key : null;
}

/** Does this coaches' password login need the /login/kod step? His own two-factor, or the
    SUPER_ADMIN_TOTP code when SUPER_ADMIN names him (coachEnvKey). */
export const coachNeedsCode = (name: string, twoFactor: boolean, cfg: OperatorConfig = operatorConfig()) =>
  twoFactor || !!coachEnvKey(name, cfg);

/** Does the sign-in form ask for a code? Always, except local dev without SUPER_ADMIN_TOTP
    (a misconfigured production still shows the field: nothing tells a visitor). */
export function codeAsked(cfg: OperatorConfig = operatorConfig()) {
  return !(cfg && cfg.key === null);
}

/** The rate limits of the platform sign-in: per IP, and per name from that IP. No per-name
    ceiling from anywhere, so failures from other IPs can't lock the operator out; password
    plus TOTP make guessing spread over many IPs hopeless anyway. */
export function platformGuards(name: string, ip: string): { guards: Guard[]; forget: string[] } {
  const pair = `platform:pair:${name}:${ip}`;
  return {
    guards: [{ key: `platform:ip:${ip}`, limit: LIMITS.ip }, { key: pair, limit: LIMITS.name, ...STRICT }],
    forget: [pair],
  };
}

/* ---------- the cookie ---------- */

const TAG = "p1";

function key(secret = process.env.AUTH_SECRET) {
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must be set (32+ chars)");
  return Buffer.from(hkdfSync("sha256", secret, "lovtac-platform", "platform-session:v1", 32));
}
const sign = (body: string) => createHmac("sha256", key()).update("platform-session:" + body).digest("hex");
function equal(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function makePlatformToken(name: string, version: number, ms = Date.now()) {
  const body = `${TAG}.${name}.${Math.floor(ms / 1000) + PLATFORM_MAX_AGE}.${version}`;
  return `${body}.${sign(body)}`;
}

/** A correctly signed, unexpired platform token, or null. */
export function checkPlatformToken(token: string | undefined, ms = Date.now()): { name: string; version: number } | null {
  const parts = token?.split(".") ?? [];
  if (parts.length !== 5 || parts[0] !== TAG) return null;
  const [, name, exp, ver, sig] = parts;
  const now = ms / 1000;
  if (!NAME_RE.test(name) || !/^\d{1,12}$/.test(exp) || !/^\d{1,10}$/.test(ver)) return null;
  if (Number(exp) <= now || Number(exp) > now + PLATFORM_MAX_AGE + 60) return null; // never longer than 8 h
  return equal(sig, sign(parts.slice(0, 4).join("."))) ? { name, version: Number(ver) } : null;
}

/** The operator for this token: signed, unexpired, the configured name, an operator account
    at the token's session version. DEV_NO_LOGIN plays no part. */
export async function platformSession(token: string | undefined, u: UserStore, cfg: OperatorConfig = operatorConfig(), ms = Date.now()) {
  const s = checkPlatformToken(token, ms);
  if (!s || !cfg || s.name !== cfg.name) return null;
  const a = await u.account(s.name);
  return a && a.role === OPERATOR && a.version === s.version ? { name: s.name } : null;
}

/** The signed-in operator, or null. Every /platform page and server action checks this. */
export async function currentOperator() {
  const token = (await cookies()).get(PLATFORM_COOKIE)?.value;
  return token ? platformSession(token, await usersReady()) : null;
}

/* ---------- sign-in ---------- */

/** Why a sign-in failed: for the audit log only, never shown. */
export type SignInFailure = "rate-limited" | "not-configured" | "not-operator-name" | "unknown-name" | "not-operator-role" | "wrong-password" | "wrong-code" | "reused-code";
export type SignInResult = { ok: true; name: string; version: number } | { ok: false; why: SignInFailure };

/** Check name + password + code. `ip` is clientKey() (a keyed hash). */
export async function signIn(
  input: { name: string; pass: string; code: string; ip: string }, u: UserStore, cfg: OperatorConfig, ms = Date.now(),
): Promise<SignInResult> {
  const name = input.name.trim().toLowerCase();
  const valid = NAME_RE.test(name);
  // per IP and per name+IP (any name, so the answer never tells which exist); counted before checking
  const { guards, forget } = platformGuards(valid ? name : "?", input.ip);
  const g = await gate(guards);
  if (g.wait) return { ok: false, why: "rate-limited" };
  const cred = valid ? await u.credentials(name) : null;
  const passOk = await verifyLogin(input.pass, cred?.hash); // scrypt for every name, known or not
  let why: SignInFailure | null = null;
  if (!cfg) why = "not-configured";
  else if (name !== cfg.name) why = "not-operator-name";
  else if (!cred) why = "unknown-name";
  else if (cred.role !== OPERATOR) why = "not-operator-role";
  else if (!passOk) why = "wrong-password";
  else if (cfg.key) {
    const step = verifyTotp(cfg.key, input.code.replace(/\s/g, ""), ms);
    if (step == null) why = "wrong-code";
    // each step once: a code at or before the last accepted step, or one taken meanwhile, is refused
    else if (step <= ((await u.totpStep(name)) ?? -1) || !(await u.takeTotpStep(name, step))) why = "reused-code";
  }
  if (why || !cred) return { ok: false, why: why ?? "unknown-name" }; // gate() already counted it
  await g.passed(forget);
  return { ok: true, name, version: cred.version };
}

/** The audit log entry for a sign-in attempt, or null for one the rate limiter refused (not
    logged: a flood must not fill the log). The typed name is kept only when it is the
    operator's (SUPER_ADMIN); anything else is "other", never the raw input. */
export function signInLogEntry(r: SignInResult, typed: string, ipHash: string, cfg: OperatorConfig): LogInput | null {
  if (!r.ok && r.why === "rate-limited") return null;
  const name = typed.trim().toLowerCase();
  return {
    event: "sign-in", name: cfg && name === cfg.name ? name : "other", ipHash,
    detail: r.ok ? { ok: true } : { ok: false, reason: r.why },
  };
}
