"use server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { startSession, endSession } from "@/lib/auth";
import { usersReady, checkPassword, hashPassword, NAME_RE, TEAM_NAME } from "@/lib/users";
import { passwordProblem } from "@/lib/password";
import { invites, INVITE_TOKEN_RE } from "@/lib/invites";
import { same, COOKIE_OPTIONS } from "@/lib/session";
import { PENDING_COOKIE, PENDING_MAX_AGE, checkPending, makePending, needsSecondFactor, superAdminConfig } from "@/lib/twofactor";
import { verifyTotp } from "@/lib/totp";
import { gate, clientKey, LIMITS } from "@/lib/ratelimit";
import { getT } from "@/lib/i18n/server";

const slow = () => new Promise(r => setTimeout(r, 600)); // makes guessing slower
// checked when the name is unknown, so both cases take as long (scrypt of "x")
const DUMMY_HASH = "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$" + "A".repeat(86) + "==";

export async function login(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const u = await usersReady();
  const name = String(form.get("name") ?? "").trim().toLowerCase();
  const pass = String(form.get("pass") ?? "");
  // per IP and per name (any name, known or not, so the answer never tells which exist)
  const nameKey = "login:name:" + (NAME_RE.test(name) ? name : "?");
  const g = await gate([{ key: "login:ip:" + await clientKey(), limit: LIMITS.ip }, { key: nameKey, limit: LIMITS.name }]);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  const cred = NAME_RE.test(name) ? await u.credentials(name) : null;
  const ok = await checkPassword(pass, cred?.hash ?? DUMMY_HASH);
  if (!cred || !ok) { await slow(); return t.errors.wrongLogin; } // gate() already counted it
  await g.passed([nameKey]); // the IP keeps its failures: one good login must not reset a guessing run
  // the super-admin gives a TOTP code first (/login/kod); no session until then
  if (needsSecondFactor(name, superAdminConfig())) {
    (await cookies()).set(PENDING_COOKIE, makePending(name, cred.version), { ...COOKIE_OPTIONS, maxAge: PENDING_MAX_AGE });
    redirect("/login/kod");
  }
  // the version read with the hash we checked: a password changed meanwhile makes this cookie stale
  await startSession(name, cred.version);
  redirect("/");
}

/* The super-admin's second step: a TOTP code after the password (the pending cookie says
   whose). Wrong codes are rate-limited per account and per IP; a code works once. */
export async function verifyCode(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const jar = await cookies();
  const p = checkPending(jar.get(PENDING_COOKIE)?.value);
  const cfg = superAdminConfig();
  const u = await usersReady();
  const a = p && needsSecondFactor(p.name, cfg) ? await u.account(p.name) : null;
  // expired, forged, no longer the super-admin, or his password changed since
  if (!p || !cfg?.key || !a || a.version !== p.version) {
    if (jar.has(PENDING_COOKIE)) jar.delete(PENDING_COOKIE);
    return t.errors.codeExpired;
  }
  const nameKey = "totp:name:" + p.name;
  const g = await gate([{ key: "totp:ip:" + await clientKey(), limit: LIMITS.name }, { key: nameKey, limit: LIMITS.name }]);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  const code = String(form.get("code") ?? "").replace(/\s/g, "");
  const step = verifyTotp(cfg.key, code, Date.now(), (await u.totpStep(p.name)) ?? -1);
  if (step == null || !(await u.takeTotpStep(p.name, step))) { await slow(); return t.errors.wrongCode; } // gate() already counted it
  await g.passed([nameKey]);
  jar.delete(PENDING_COOKIE);
  await startSession(p.name, a.version, { secondFactor: "verified" });
  redirect("/");
}

/* The team link (/lag/<token>): log in to the shared team account. Rate-limited per IP,
   since the token is a secret. */
export async function joinTeam(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const g = await gate([{ key: "team:ip:" + await clientKey(), limit: LIMITS.name * 2 }]);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  const u = await usersReady();
  const want = await u.teamLink();
  const given = String(form.get("token") ?? "");
  const a = await u.account(TEAM_NAME);
  if (!want || !same(given, want) || a?.role !== "team") { await slow(); return t.errors.teamLinkInvalid; } // gate() already counted it
  await g.passed([]);
  await startSession(TEAM_NAME, a.version);
  redirect("/");
}

/* An invite (/inbjudan/<token>): a trainer makes his own account, an admin in the team.
   The invite is taken atomically before the account is made, and given back if the name
   is taken, so one link makes one account. Rate-limited per IP, the token is a secret. */
export async function acceptInvite(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const name = String(form.get("name") ?? "").trim().toLowerCase();
  const pass = String(form.get("pass") ?? ""), pass2 = String(form.get("pass2") ?? "");
  if (!NAME_RE.test(name)) return t.errors.nameRule;
  if (name === TEAM_NAME) return t.errors.nameTaken;
  const bad = passwordProblem(pass, name, t);
  if (bad) return bad;
  if (pass !== pass2) return t.errors.passwordsDiffer;
  const g = await gate([{ key: "invite:ip:" + await clientKey(), limit: LIMITS.name * 2 }]);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  const token = String(form.get("token") ?? "");
  const taken = INVITE_TOKEN_RE.test(token) ? await invites().use(token, name) : null;
  if (!taken) { await slow(); return t.errors.inviteInvalid; } // gate() already counted it
  await g.passed([]);
  const version = await (await usersReady()).add(name, await hashPassword(pass), "admin");
  if (version == null) { await invites().release(taken); return t.errors.nameTaken; }
  await startSession(name, version);
  redirect("/");
}

export async function logout() {
  await endSession();
  redirect("/login");
}
