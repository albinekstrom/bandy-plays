/* TOTP (RFC 6238 over RFC 4226 HOTP): HMAC-SHA1, 30 s steps, 6 digits. node:crypto only.
   Pure (no server-only), so scripts/totp-new.ts can use it too. */
import { createHmac, timingSafeEqual } from "node:crypto";

export const PERIOD = 30;
export const DIGITS = 6;
/** RFC 4226 R6: at least 128 bits of key. */
export const MIN_KEY_BYTES = 16;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Uint8Array) {
  let bits = 0, value = 0, out = "";
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Bytes of a base32 string (spaces, dashes, padding and case ignored), or null if it isn't base32. */
export function base32Decode(s: string): Buffer | null {
  const clean = s.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  if (!clean || !/^[A-Z2-7]+$/.test(clean)) return null;
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const c of clean) {
    value = (value << 5) | ALPHABET.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** The key in a SUPER_ADMIN_TOTP-style value, or null when it is not valid base32 of 128+ bits. */
export function totpKey(secret: string | undefined): Buffer | null {
  const k = secret ? base32Decode(secret) : null;
  return k && k.length >= MIN_KEY_BYTES ? k : null;
}

/** RFC 4226 HOTP: the code for `counter`. */
export function hotp(key: Uint8Array, counter: number, digits = DIGITS) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

/** The time step for a time in milliseconds. */
export const stepAt = (ms: number) => Math.floor(ms / 1000 / PERIOD);

/** RFC 6238 TOTP at a time in milliseconds. */
export const totp = (key: Uint8Array, ms: number, digits = DIGITS) => hotp(key, stepAt(ms), digits);

/** The time step a 6-digit code belongs to (now, or one step either side), or null.
    Steps at or before `after` (the last accepted one) are refused: a code works once. */
export function verifyTotp(key: Uint8Array, code: string, ms: number, after = -1): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const given = Buffer.from(code);
  const now = stepAt(ms);
  let found: number | null = null;
  // check all three (no early exit), keep the latest match
  for (const s of [now - 1, now, now + 1]) {
    if (s < 0) continue;
    const ok = timingSafeEqual(Buffer.from(hotp(key, s)), given);
    if (ok && s > after) found = s;
  }
  return found;
}

/** The otpauth:// URI an authenticator app reads (as a QR code). */
export function otpauthUri(secret: string, account: string, issuer: string) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const q = new URLSearchParams({ secret, issuer, algorithm: "SHA1", digits: String(DIGITS), period: String(PERIOD) });
  return `otpauth://totp/${label}?${q}`;
}
