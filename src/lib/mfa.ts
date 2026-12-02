/* A trainer's own two-factor (TOTP), optional, switched on in Inställningar. The super-admin's
   env secret (twofactor.ts) is separate and still decides who is super-admin.

   - Secret: 160 random bits, stored sealed: AES-256-GCM, key from AUTH_SECRET by HKDF-SHA256,
     the account name as associated data (a sealed secret can't be moved to another row),
     "v1.<iv>.<ciphertext>.<tag>" (base64url). Changing AUTH_SECRET makes them unreadable.
   - Backup codes: 8, shown once; stored as HMAC-SHA256 (HKDF key, name bound), each works once.
   - A code (either kind) is checked by checkSecondFactor; login and switching it off use it. */
import "server-only";
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomInt } from "node:crypto";
import { verifyTotp } from "./totp";
import { needsSecondFactor, type SuperAdminConfig } from "./twofactor";
import type { UserStore } from "./users";

export const SECRET_BYTES = 20; // 160 bits, as RFC 4226 recommends
export const BACKUP_CODES = 8;
const SEAL = "v1";
// no 0/o, 1/l/i: read off paper and typed on a phone
const BACKUP_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const BACKUP_LEN = 10;
const BACKUP_RE = new RegExp(`^[${BACKUP_ALPHABET}]{${BACKUP_LEN}}$`);

function derive(info: string, secret = process.env.AUTH_SECRET) {
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must be set (32+ chars)");
  return Buffer.from(hkdfSync("sha256", secret, "lovtac-2fa", info, 32));
}

export const newTotpSecret = () => randomBytes(SECRET_BYTES);

/** The TOTP key sealed for `name`. */
export function sealSecret(key: Uint8Array, name: string, authSecret?: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", derive("totp-secret:" + SEAL, authSecret), iv, { authTagLength: 16 });
  c.setAAD(Buffer.from("totp:" + name));
  const ct = Buffer.concat([c.update(key), c.final()]);
  return [SEAL, iv.toString("base64url"), ct.toString("base64url"), c.getAuthTag().toString("base64url")].join(".");
}

/** The TOTP key, or null if `sealed` is not one of ours for `name` (tampered, other account,
    other AUTH_SECRET, unknown version). */
export function openSecret(sealed: string | null | undefined, name: string, authSecret?: string): Buffer | null {
  const parts = sealed?.split(".") ?? [];
  if (parts.length !== 4 || parts[0] !== SEAL) return null;
  const [iv, ct, tag] = parts.slice(1).map(x => Buffer.from(x, "base64url"));
  if (iv.length !== 12 || tag.length !== 16 || !ct.length) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", derive("totp-secret:" + SEAL, authSecret), iv, { authTagLength: 16 });
    d.setAAD(Buffer.from("totp:" + name));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]);
  } catch { return null; }
}

/** New backup codes as shown to the user ("abcde-fghjk"). */
export function newBackupCodes(n = BACKUP_CODES) {
  return Array.from({ length: n }, () => {
    let s = "";
    for (let i = 0; i < BACKUP_LEN; i++) s += BACKUP_ALPHABET[randomInt(BACKUP_ALPHABET.length)];
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

/** What is stored for a backup code, or null if `code` can't be one (spaces, dashes, case ignored). */
export function backupHash(name: string, code: string, authSecret?: string) {
  const c = code.replace(/[\s-]/g, "").toLowerCase();
  if (!BACKUP_RE.test(c)) return null;
  return createHmac("sha256", derive("backup-code:" + SEAL, authSecret)).update(`${name}:${c}`).digest("hex");
}

/** Does this password login need the code step? The super-admin (env secret) or an account
    with its own two-factor on. */
export const loginNeedsCode = (name: string, twoFactor: boolean, cfg: SuperAdminConfig) => twoFactor || needsSecondFactor(name, cfg);

/** Check a code for `name`: a 6-digit TOTP code (the super-admin's env secret when `cfg`
    names him, then his own) or one of his backup codes. Each step and each backup code works
    once. superAdmin: it was the env secret's code. null: wrong, used, or nothing to check. */
export async function checkSecondFactor(u: UserStore, name: string, given: string, cfg: SuperAdminConfig, ms = Date.now()): Promise<{ superAdmin: boolean } | null> {
  const code = given.replace(/\s/g, "");
  const own = await u.twoFactor(name);
  const on = own?.on ? own : null;
  if (/^\d{6}$/.test(code)) {
    if (cfg?.key && needsSecondFactor(name, cfg)) {
      const step = verifyTotp(cfg.key, code, ms, (await u.totpStep(name)) ?? -1);
      if (step != null && (await u.takeTotpStep(name, step))) return { superAdmin: true };
    }
    const key = on ? openSecret(on.secret, name) : null;
    if (!key) return null;
    const step = verifyTotp(key, code, ms, on?.step ?? -1);
    return step != null && (await u.takeTwoFactorStep(name, step)) ? { superAdmin: false } : null;
  }
  const h = on ? backupHash(name, code) : null;
  return h && (await u.useBackupCode(name, h)) ? { superAdmin: false } : null;
}
