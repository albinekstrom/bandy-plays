/* Password resets by e-mail: "Glömt lösenordet?" (/login/glomt) mails a one-time link
   (/login/aterstall/<token>) to the address on the account. Sign-in stays name + password.

   - Token: 32 random bytes (base64url); only its SHA-256 is stored. Valid RESET_MINUTES,
     used once (one atomic UPDATE). A new one for the same name, a used one, a new e-mail
     address and a removed account end the older unused ones. Rows go after a day.
   - The request never tells whether the name or address exists: the caller shows one
     answer, keeps the time about the same and sends the mail after the response.
   - Completing it: a new password (passwordProblem), and a code from his app or a backup
     code when the account has its own two-factor on. The password change ends every session.
   - Never for the team account (it has no password and no address).
   Neon when DATABASE_URL is set, otherwise .data/password_resets.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { usersReady, hashPassword, normalEmail, NAME_RE, TEAM_NAME } from "./users";
import { passwordProblem } from "./password";
import { checkSecondFactor } from "./mfa";
import { needsSecondFactor, superAdminConfig } from "./twofactor";
import { gate, ipHash, ownerGuards, LIMITS, type Guard } from "./ratelimit";
import type { Dict } from "./i18n/sv";

export const RESET_MINUTES = 30;
export const RESET_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes in base64url
const KEEP_MS = 86400_000; // used and expired rows are dropped after a day

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");

interface ResetStore {
  /** A new token for `name`; his older unused ones stop working. Returned only here. */
  create(name: string): Promise<string>;
  /** Whose unused, unexpired token this is (for showing the page; use() decides). */
  valid(token: string): Promise<string | null>;
  /** Use the token, atomically: whose it was, or null if used, expired or unknown. */
  use(token: string): Promise<string | null>;
  /** End every unused token of `name` (new address, account removed). */
  forget(name: string): Promise<void>;
}

type Rec = { id: string; name: string; hash: string; createdAt: string; expiresAt: string; usedAt?: string };
const FILE = join(process.cwd(), ".data", "password_resets.json");
const readAll = () => readJson<Rec[]>(FILE, []);
const open = (r: Rec, now = Date.now()) => !r.usedAt && Date.parse(r.expiresAt) > now;

const fileStore: ResetStore = {
  create(name) {
    return locked(FILE, async () => {
      const token = newToken(), now = Date.now();
      const keep = (await readAll()).filter(r => Date.parse(r.expiresAt) > now - KEEP_MS && !(r.name === name && !r.usedAt));
      keep.push({ id: randomUUID(), name, hash: tokenHash(token), createdAt: new Date(now).toISOString(), expiresAt: new Date(now + RESET_MINUTES * 60_000).toISOString() });
      await writeJson(FILE, keep);
      return token;
    });
  },
  async valid(token) { const h = tokenHash(token); return (await readAll()).find(r => r.hash === h && open(r))?.name ?? null; },
  use(token) {
    return locked(FILE, async () => {
      const all = await readAll(), h = tokenHash(token);
      const r = all.find(x => x.hash === h && open(x));
      if (!r) return null;
      r.usedAt = new Date().toISOString();
      await writeJson(FILE, all);
      return r.name;
    });
  },
  forget(name) {
    return locked(FILE, async () => {
      const all = await readAll();
      if (!all.some(r => r.name === name && !r.usedAt)) return;
      await writeJson(FILE, all.filter(r => !(r.name === name && !r.usedAt)));
    });
  },
};

function neonStore(url: string): ResetStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // a new table only: nothing existing changes
  const init = () => (ready ??= sql`
    CREATE TABLE IF NOT EXISTS password_resets (
      id uuid PRIMARY KEY,
      name text NOT NULL,
      token_hash text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      used_at timestamptz
    )`.catch(e => { ready = null; throw e; }));
  return {
    async create(name) {
      await init();
      const token = newToken();
      await sql.transaction([
        sql`DELETE FROM password_resets WHERE (name = ${name} AND used_at IS NULL) OR expires_at < now() - interval '1 day'`,
        sql`INSERT INTO password_resets (id, name, token_hash, expires_at)
            VALUES (${randomUUID()}, ${name}, ${tokenHash(token)}, now() + make_interval(mins => ${RESET_MINUTES}::int))`,
      ]);
      return token;
    },
    async valid(token) {
      await init();
      return ((await sql`SELECT name FROM password_resets WHERE token_hash = ${tokenHash(token)} AND used_at IS NULL AND expires_at > now()`) as { name: string }[])[0]?.name ?? null;
    },
    async use(token) {
      await init();
      // one statement: two tabs with the same link can't both set a password
      return ((await sql`UPDATE password_resets SET used_at = now()
        WHERE token_hash = ${tokenHash(token)} AND used_at IS NULL AND expires_at > now() RETURNING name`) as { name: string }[])[0]?.name ?? null;
    },
    async forget(name) {
      await init();
      await sql`DELETE FROM password_resets WHERE name = ${name} AND used_at IS NULL`;
    },
  };
}

let chosen: ResetStore | null = null;
export function resets(): ResetStore {
  return (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
}

/* ---------- the two steps, without cookies or headers (the server actions add those) ---------- */

/** Mails at most this many links per account per 15 minutes, whatever is typed. */
export const RESET_MAILS = 3;

/** Who gets a link for `input` (a name or an e-mail address): the account and its address,
    or null (unknown, no address, the team account). */
export async function resetTarget(input: string): Promise<{ name: string; email: string } | null> {
  const u = await usersReady();
  const given = input.trim().toLowerCase();
  if (given.includes("@")) {
    const email = normalEmail(given);
    const name = email ? await u.nameByEmail(email) : null;
    return name && email && name !== TEAM_NAME ? { name, email } : null;
  }
  if (!NAME_RE.test(given) || given === TEAM_NAME) return null;
  const a = await u.account(given);
  const email = a && a.role !== "team" ? await u.email(given) : null;
  return email ? { name: given, email } : null;
}

/** "Glömt lösenordet?": a token for the account `input` names, handed to `deliver` (which
    mails it), if it has an address. The result says nothing about the account: "limited"
    comes from counts kept per IP and per typed text, the same for every input. A per-account
    cap (RESET_MAILS) silently stops further mails. `ip` from clientKey(). */
export async function requestReset(input: string, ip: string, deliver: (to: { name: string; email: string }, token: string) => Promise<void>): Promise<"sent" | "limited"> {
  const typed = input.trim().toLowerCase().slice(0, 300);
  // every request counts (nothing is given back): this limits requests, not failures
  const g = await gate([
    { key: "reset:ip:" + ip, limit: LIMITS.ip / 2 },
    { key: "reset:in:" + ipHash("reset:" + typed), limit: RESET_MAILS }, // a keyed hash: no address in the table
  ]);
  if (g.wait) return "limited";
  const who = await resetTarget(typed);
  if (!who) return "sent";
  const cap: Guard = { key: "reset:mail:" + who.name, limit: RESET_MAILS };
  if ((await gate([cap])).wait) return "sent"; // enough mails to him for now: same answer
  await deliver(who, await resets().create(who.name));
  return "sent";
}

const slow = () => new Promise(r => setTimeout(r, 600)); // makes guessing slower

export type ResetInput = { token: string; pass: string; pass2: string; code: string };
export type ResetResult =
  | { ok: true; name: string; version: number; codeStep: boolean }
  | { ok: false; msg: string; invalid?: boolean };

/** The link's form: a new password (and a code if his own two-factor is on). On success the
    token is used, the password set and every session ended; `version` is the new session
    version. codeStep: the super-admin, whose login still needs the env secret's code
    (/login/kod) before a session. `ip` from clientKey(). */
export async function completeReset(f: ResetInput, ip: string, t: Dict): Promise<ResetResult> {
  const invalid = { ok: false as const, msg: t.errors.resetInvalid, invalid: true };
  if (!RESET_TOKEN_RE.test(f.token)) return invalid;
  const g = await gate([{ key: "reset-use:ip:" + ip, limit: LIMITS.name * 2 }]);
  if (g.wait) return { ok: false, msg: t.errors.tooMany };
  const name = await resets().valid(f.token);
  const u = await usersReady();
  const a = name ? await u.account(name) : null;
  if (!name || !a || a.role === "team" || name === TEAM_NAME) { await slow(); return invalid; } // gate() already counted it
  await g.passed([]);
  const bad = passwordProblem(f.pass, name, t);
  if (bad) return { ok: false, msg: bad };
  if (f.pass !== f.pass2) return { ok: false, msg: t.errors.passwordsDiffer };
  if ((await u.twoFactor(name))?.on) {
    // as when he logs in: his name is locked strictly (and the IP)
    const { guards, forget } = ownerGuards("totp", name, ip);
    const c = await gate(guards);
    if (c.wait) return { ok: false, msg: t.errors.tooMany };
    // his own secret and backup codes only; the super-admin's env code comes at /login/kod
    if (!(await checkSecondFactor(u, name, f.code, null))) { await slow(); return { ok: false, msg: t.errors.wrongCode }; } // counted
    await c.passed(forget);
  }
  const hash = await hashPassword(f.pass);
  if ((await resets().use(f.token)) !== name) return invalid; // used meanwhile (another tab)
  const r = await u.setHash(name, hash); // bumps session_version: logged out everywhere
  if (!r.ok) return invalid;
  await resets().forget(name);
  return { ok: true, name, version: r.version, codeStep: needsSecondFactor(name, superAdminConfig()) };
}
