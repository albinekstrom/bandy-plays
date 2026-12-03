/* Password resets by e-mail: "Glömt lösenordet?" (/login/glomt) mails a one-time link
   (/login/aterstall/<token>) to the account's CONFIRMED address (emails.ts). Sign-in stays
   name + password.

   - Token: 32 random bytes (base64url); only its SHA-256 is stored. Valid RESET_MINUTES,
     used once (one atomic UPDATE). A new one for the same name (serialised per name, so
     only one link is live), a used one, a changed address and a removed account end the
     older unused ones. Rows go a day after they expire.
   - The request never tells whether the name or address exists: resetAllowed() limits only
     by IP and by the typed text (the same for every input); the caller answers at once and
     does sendReset() (lookup, token, mail) after the response.
   - Completing it: a new password (passwordProblem), and a code from his app or a backup
     code when the account has its own two-factor on. The token is claimed before the code
     is checked (and given back if the code is wrong), so a lost race never uses up a code.
     The password change ends every session. Signing in afterwards is /login's own path
     (signInAfterReset: coachLogin, coachNeedsCode).
   - Never for the team account (it has no password and no address), nor for the operator
     (/platform, platform.ts): no link is made for him and his row is never changed here.
   Neon when DATABASE_URL is set, otherwise .data/password_resets.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { usersReady, hashPassword, normalEmail, NAME_RE, TEAM_NAME, OPERATOR, type Role } from "./users";
import { passwordProblem } from "./password";
import { checkSecondFactor } from "./mfa";
import { coachLogin } from "./auth";
import { shownAs } from "./clubLogin";
import { coachNeedsCode } from "./platform";
import { gate, quota, ipHash, ownerGuards, LIMITS } from "./ratelimit";
import type { Dict } from "./i18n/sv";

export const RESET_MINUTES = 30;
export const RESET_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes in base64url
const KEEP_MS = 86400_000; // used and expired rows are dropped a day after they expire

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");

interface ResetStore {
  /** A new token for `name`; his older unused ones stop working. Returned only here. */
  create(name: string): Promise<string>;
  /** Whose unused, unexpired token this is (for showing the page; use() decides). */
  valid(token: string): Promise<string | null>;
  /** Use the token, atomically: whose it was, or null if used, expired or unknown. */
  use(token: string): Promise<string | null>;
  /** Give a used token back (the code that followed was wrong), unless it has expired or a
      newer one was made for the name meanwhile. */
  release(token: string): Promise<void>;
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
  release(token) {
    return locked(FILE, async () => {
      const all = await readAll(), h = tokenHash(token);
      const r = all.find(x => x.hash === h && x.usedAt && Date.parse(x.expiresAt) > Date.now());
      if (!r || all.some(x => x.name === r.name && x.createdAt > r.createdAt)) return;
      delete r.usedAt;
      await writeJson(FILE, all);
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
      // per name, one after the other: the DELETE of a second request sees the first's row
      await sql.transaction([
        sql`SELECT pg_advisory_xact_lock(hashtext(${"password-reset:" + name}))`,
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
    async release(token) {
      await init();
      await sql`UPDATE password_resets AS r SET used_at = NULL
        WHERE r.token_hash = ${tokenHash(token)} AND r.used_at IS NOT NULL AND r.expires_at > now()
          AND NOT EXISTS (SELECT 1 FROM password_resets n WHERE n.name = r.name AND n.created_at > r.created_at)`;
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

/** Fixed windows of 15 minutes: reset requests per IP, per typed text, and mails per account. */
export const RESET_LIMITS = { ip: LIMITS.ip / 2, typed: 3, mails: 3 } as const;

const typedOf = (input: string) => input.trim().toLowerCase().slice(0, 300);

/** A coaches' account a reset may touch: not the team account, not the operator (/platform). */
const resettable = (name: string, a: { role: Role } | null) =>
  !!a && name !== TEAM_NAME && a.role !== "team" && a.role !== OPERATOR;

/** Who gets a link for `input` (a name or an e-mail address): the account and its confirmed
    address, or null (unknown, no confirmed address, the team account, the operator). */
export async function resetTarget(input: string): Promise<{ name: string; email: string } | null> {
  const u = await usersReady();
  const given = typedOf(input);
  if (given.includes("@")) {
    const email = normalEmail(given);
    const name = email ? await u.nameByEmail(email) : null;
    return name && email && resettable(name, await u.account(name)) ? { name, email } : null;
  }
  if (!NAME_RE.test(given) || given === TEAM_NAME) return null;
  const e = resettable(given, await u.account(given)) ? await u.email(given) : null;
  return e?.confirmed ? { name: given, email: e.email } : null;
}

/** "Glömt lösenordet?", the part before the answer: may this caller ask now? Counts per IP
    and per typed text only (a keyed hash: no address in the table), so the result is the
    same for every input, whether or not it is an account. `ip` from clientKey(). */
export async function resetAllowed(input: string, ip: string): Promise<boolean> {
  return (await quota("reset:ip:" + ip, RESET_LIMITS.ip)) &&
    (await quota("reset:in:" + ipHash("reset:" + typedOf(input)), RESET_LIMITS.typed));
}

/** The part after the answer: a token for the account `input` names, handed to `deliver`
    (which mails it), if it has a confirmed address and is under its mail cap. */
export async function sendReset(input: string, deliver: (to: { name: string; email: string }, token: string) => Promise<void>): Promise<boolean> {
  const who = await resetTarget(input);
  if (!who || !(await quota("reset:mail:" + who.name, RESET_LIMITS.mails))) return false;
  await deliver(who, await resets().create(who.name));
  return true;
}

const slow = () => new Promise(r => setTimeout(r, 600)); // makes guessing slower

export type ResetInput = { token: string; pass: string; pass2: string; code: string };
export type ResetResult =
  | { ok: true; name: string; version: number; codeChecked: boolean }
  | { ok: false; msg: string; invalid?: boolean };

/** The link's form: a new password (and a code if his own two-factor is on). On success the
    token is used, the password set and every session ended; `version` is the new session
    version; codeChecked: his own code was given and checked here. No session yet: that is
    signInAfterReset(). Never for the team account or the operator. `ip` from clientKey(). */
export async function completeReset(f: ResetInput, ip: string, t: Dict): Promise<ResetResult> {
  const invalid = { ok: false as const, msg: t.errors.resetInvalid, invalid: true };
  if (!RESET_TOKEN_RE.test(f.token)) return invalid;
  const g = await gate([{ key: "reset-use:ip:" + ip, limit: LIMITS.name * 2 }]);
  if (g.wait) return { ok: false, msg: t.errors.tooMany };
  const name = await resets().valid(f.token);
  const u = await usersReady();
  const a = name ? await u.account(name) : null;
  if (!name || !resettable(name, a)) { await slow(); return invalid; } // gate() already counted it
  await g.passed([]);
  const bad = passwordProblem(f.pass, [name, await shownAs(u, name)], t);
  if (bad) return { ok: false, msg: bad };
  if (f.pass !== f.pass2) return { ok: false, msg: t.errors.passwordsDiffer };
  const twoFactor = !!(await u.twoFactor(name))?.on;
  // as when he logs in: his name is locked strictly (and the IP)
  const c = twoFactor ? await gate(ownerGuards("totp", name, ip).guards) : null;
  if (c?.wait) return { ok: false, msg: t.errors.tooMany };
  const hash = await hashPassword(f.pass);
  // claim the link first: a request that loses the race stops here, before any code is used
  if ((await resets().use(f.token)) !== name) return invalid;
  if (c) {
    // his own secret and backup codes only; the SUPER_ADMIN_TOTP code of a coach SUPER_ADMIN names comes at /login/kod
    if (!(await checkSecondFactor(u, name, f.code))) {
      await resets().release(f.token); // a mistyped code must not cost him the link
      await slow();
      return { ok: false, msg: t.errors.wrongCode }; // counted
    }
    await c.passed(ownerGuards("totp", name, ip).forget);
  }
  const r = await u.setHash(name, hash); // bumps session_version: logged out everywhere
  if (!r.ok) return invalid;
  await resets().forget(name);
  return { ok: true, name, version: r.version, codeChecked: !!c };
}

/** After completeReset(): how this browser signs in, by /login's own path with the new
    password: coachLogin (one read of hash, version, role and two-factor; the operator gets
    null), then coachNeedsCode. His own code, already given on the reset form (codeChecked),
    counts as the code step, as /login/kod would accept that code; a coach SUPER_ADMIN names
    still gives the env code there (codeStep). null: no session (the password or the account
    changed meanwhile). */
export async function signInAfterReset(name: string, pass: string, codeChecked: boolean): Promise<{ version: number; codeStep: boolean } | null> {
  const cred = await coachLogin(await usersReady(), name, pass);
  return cred ? { version: cred.version, codeStep: coachNeedsCode(name, cred.twoFactor && !codeChecked) } : null;
}
