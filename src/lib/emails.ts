/* A trainer's e-mail address must be confirmed before a reset link may go to it. Saving an
   address (Inställningar, or the invite form) only stores it as pending here and mails a
   confirmation link (/login/bekrafta/<token>); using that link makes it the account's
   address (users.email + email_confirmed_at). A confirmed address that is being replaced or
   removed gets a notice. Whether an address is taken by another account is never shown: the
   answer is the same, only no link is mailed. Never for the team account or the operator
   (/platform): the store refuses to confirm an address for either.

   - Token: 32 random bytes (base64url), only its SHA-256 stored, CONFIRM_HOURS, used once
     (one atomic UPDATE). A new one for the same name ends his older unused ones (serialised
     per name). Rows go a day after they expire.
   Neon when DATABASE_URL is set, otherwise .data/email_confirmations.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { usersReady, normalEmail, OPERATOR, type Expect, type Role } from "./users";
import { gate, quota, LIMITS } from "./ratelimit";
import { resets } from "./resets";

export const CONFIRM_HOURS = 24;
export const CONFIRM_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes in base64url
/** Confirmation mails per account per 15 minutes (a fixed window). */
export const CONFIRM_MAILS = 3;
const KEEP_MS = 86400_000;

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");

export type Pending = { name: string; email: string };

interface ConfirmStore {
  /** A new token for `name` and `email`; his older unused ones stop working. Returned only here. */
  create(name: string, email: string): Promise<string>;
  /** The address `name` is waiting to confirm, or null. */
  pending(name: string): Promise<string | null>;
  /** Whose unused, unexpired token this is, and for which address (use() decides). */
  valid(token: string): Promise<Pending | null>;
  /** Use the token, atomically, or null if used, expired or unknown. */
  use(token: string): Promise<Pending | null>;
  /** End every unused token of `name`. */
  forget(name: string): Promise<void>;
}

type Rec = Pending & { id: string; hash: string; createdAt: string; expiresAt: string; usedAt?: string };
const FILE = join(process.cwd(), ".data", "email_confirmations.json");
const readAll = () => readJson<Rec[]>(FILE, []);
const open = (r: Rec, now = Date.now()) => !r.usedAt && Date.parse(r.expiresAt) > now;

const fileStore: ConfirmStore = {
  create(name, email) {
    return locked(FILE, async () => {
      const token = newToken(), now = Date.now();
      const keep = (await readAll()).filter(r => Date.parse(r.expiresAt) > now - KEEP_MS && !(r.name === name && !r.usedAt));
      keep.push({ id: randomUUID(), name, email, hash: tokenHash(token), createdAt: new Date(now).toISOString(), expiresAt: new Date(now + CONFIRM_HOURS * 3600_000).toISOString() });
      await writeJson(FILE, keep);
      return token;
    });
  },
  async pending(name) { return (await readAll()).filter(r => r.name === name && open(r)).at(-1)?.email ?? null; },
  async valid(token) {
    const h = tokenHash(token), r = (await readAll()).find(x => x.hash === h && open(x));
    return r ? { name: r.name, email: r.email } : null;
  },
  use(token) {
    return locked(FILE, async () => {
      const all = await readAll(), h = tokenHash(token);
      const r = all.find(x => x.hash === h && open(x));
      if (!r) return null;
      r.usedAt = new Date().toISOString();
      await writeJson(FILE, all);
      return { name: r.name, email: r.email };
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

function neonStore(url: string): ConfirmStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // a new table only: nothing existing changes
  const init = () => (ready ??= sql`
    CREATE TABLE IF NOT EXISTS email_confirmations (
      id uuid PRIMARY KEY,
      name text NOT NULL,
      email text NOT NULL,
      token_hash text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      used_at timestamptz
    )`.catch(e => { ready = null; throw e; }));
  return {
    async create(name, email) {
      await init();
      const token = newToken();
      // per name, one after the other: the DELETE of a second request sees the first's row
      await sql.transaction([
        sql`SELECT pg_advisory_xact_lock(hashtext(${"email-confirm:" + name}))`,
        sql`DELETE FROM email_confirmations WHERE (name = ${name} AND used_at IS NULL) OR expires_at < now() - interval '1 day'`,
        sql`INSERT INTO email_confirmations (id, name, email, token_hash, expires_at)
            VALUES (${randomUUID()}, ${name}, ${email}, ${tokenHash(token)}, now() + make_interval(hours => ${CONFIRM_HOURS}::int))`,
      ]);
      return token;
    },
    async pending(name) {
      await init();
      return ((await sql`SELECT email FROM email_confirmations WHERE name = ${name} AND used_at IS NULL AND expires_at > now()
        ORDER BY created_at DESC LIMIT 1`) as { email: string }[])[0]?.email ?? null;
    },
    async valid(token) {
      await init();
      return ((await sql`SELECT name, email FROM email_confirmations WHERE token_hash = ${tokenHash(token)} AND used_at IS NULL AND expires_at > now()`) as Pending[])[0] ?? null;
    },
    async use(token) {
      await init();
      return ((await sql`UPDATE email_confirmations SET used_at = now()
        WHERE token_hash = ${tokenHash(token)} AND used_at IS NULL AND expires_at > now() RETURNING name, email`) as Pending[])[0] ?? null;
    },
    async forget(name) {
      await init();
      await sql`DELETE FROM email_confirmations WHERE name = ${name} AND used_at IS NULL`;
    },
  };
}

let chosen: ConfirmStore | null = null;
export function confirmations(): ConfirmStore {
  return (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
}

/** The mails a change sends (the caller sends them after the response). */
export type EmailMails = {
  /** The confirmation link for a new address. */
  confirm(to: string, name: string, token: string): Promise<void>;
  /** To the confirmed address being replaced or removed. */
  notice(to: string, name: string): Promise<void>;
};

/** My address, after my password was checked (`expect` is the version it was checked at).
    "" removes it at once (and any pending one). A new address becomes pending and gets a
    link, unless another account has it confirmed or CONFIRM_MAILS per 15 minutes are used up: then nothing
    is mailed, and the answer is the same ("sent"). */
export async function changeEmail(name: string, raw: string, expect: Expect, mails: EmailMails):
  Promise<"sent" | "removed" | "unchanged" | "invalid" | "changed" | "missing"> {
  const u = await usersReady();
  const cur = await u.email(name);
  if (!raw.trim()) {
    const r = await u.removeEmail(name, expect);
    if (!r.ok) return r.why;
    await confirmations().forget(name);
    await resets().forget(name); // links already sent to it end
    if (cur?.confirmed) await mails.notice(cur.email, name);
    return "removed";
  }
  const email = normalEmail(raw);
  if (!email) return "invalid";
  const a = await u.account(name);
  if (!a || a.role === "team" || a.role === OPERATOR) return "missing";
  if (a.version !== expect.version || (expect.role && a.role !== expect.role)) return "changed";
  if (cur?.confirmed && cur.email === email) { await confirmations().forget(name); return "unchanged"; }
  // pending even when taken, so the page shows the same thing either way
  const token = await confirmations().create(name, email);
  if (cur?.confirmed) await mails.notice(cur.email, name);
  const other = await u.nameByEmail(email);
  if ((!other || other === name) && (await quota("email:mail:" + name, CONFIRM_MAILS))) await mails.confirm(email, name, token);
  return "sent";
}

/** Must this user give an address (the home page's dialog)? A trainer (an admin account)
    with neither a confirmed address nor one waiting for its link. Never the team account,
    the operator or an old player account. An unconfirmed address from before confirmation
    existed doesn't count: it is never mailed. A pending link that expired unused asks again. */
export async function needsEmail(me: { name: string; role: Role } | null): Promise<boolean> {
  if (me?.role !== "admin") return false;
  const u = await usersReady();
  if ((await u.account(me.name))?.role !== "admin") return false; // the row decides, not the session
  if ((await u.email(me.name))?.confirmed) return false;
  return !(await confirmations().pending(me.name));
}

/** The confirmation link was used (POST from its page). `ip` from clientKey(). */
export async function confirmEmail(token: string, ip: string): Promise<{ ok: true; name: string; email: string } | { ok: false; limited?: boolean }> {
  if (!CONFIRM_TOKEN_RE.test(token)) return { ok: false };
  const g = await gate([{ key: "email-confirm:ip:" + ip, limit: LIMITS.name * 2 }]);
  if (g.wait) return { ok: false, limited: true };
  const p = await confirmations().use(token);
  if (!p) return { ok: false }; // gate() already counted it
  await g.passed([]);
  if ((await (await usersReady()).setConfirmedEmail(p.name, p.email)) !== "ok") return { ok: false };
  await confirmations().forget(p.name);
  await resets().forget(p.name); // links sent to the old address end
  return { ok: true, ...p };
}
