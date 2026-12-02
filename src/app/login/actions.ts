"use server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { startSession, endSession, coachLogin } from "@/lib/auth";
import { usersReady, hashPassword, needsRehash, NAME_RE, TEAM_NAME, OPERATOR } from "@/lib/users";
import { passwordProblem } from "@/lib/password";
import { invites, INVITE_TOKEN_RE } from "@/lib/invites";
import { same, COOKIE_OPTIONS } from "@/lib/session";
import { PENDING_COOKIE, PENDING_MAX_AGE, checkPending, makePending } from "@/lib/twofactor";
import { checkSecondFactor } from "@/lib/mfa";
import { reservedName, coachEnvKey, coachNeedsCode } from "@/lib/platform";
import { gate, clientKey, accountGuards, ownerGuards, LIMITS } from "@/lib/ratelimit";
import { getT } from "@/lib/i18n/server";

const slow = () => new Promise(r => setTimeout(r, 600)); // makes guessing slower

export async function login(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const u = await usersReady();
  const name = String(form.get("name") ?? "").trim().toLowerCase();
  const pass = String(form.get("pass") ?? "");
  // per IP, per name+IP and per name (any name, known or not, so the answer never tells which exist)
  const { guards, forget } = accountGuards("login", NAME_RE.test(name) ? name : "?", await clientKey());
  const g = await gate(guards);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  // an unknown name costs as much as an account; the operator (/platform) is refused like a wrong password
  const cred = await coachLogin(u, name, pass);
  if (!cred) { await slow(); return t.errors.wrongLogin; } // gate() already counted it
  await g.passed(forget); // the IP and the per-name ceiling keep their failures: one good login must not reset a guessing run
  // a hash at another scrypt cost than today's: the same password at today's cost, nobody logged out
  if (needsRehash(cred.hash)) await u.rehash(name, cred.hash, await hashPassword(pass)).catch(() => {});
  // his own two-factor, or the SUPER_ADMIN_TOTP code if SUPER_ADMIN names him: a code first (/login/kod); no session until then
  if (coachNeedsCode(name, cred.twoFactor)) {
    (await cookies()).set(PENDING_COOKIE, makePending(name, cred.version), { ...COOKIE_OPTIONS, maxAge: PENDING_MAX_AGE });
    redirect("/login/kod");
  }
  // the version read with the hash we checked: a password changed meanwhile makes this cookie stale
  await startSession(name, cred.version);
  redirect("/");
}

/* The second step: a TOTP code or a backup code after the password (the pending cookie says
   whose). Wrong codes are rate-limited per account and per IP; a code works once. */
export async function verifyCode(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const jar = await cookies();
  const p = checkPending(jar.get(PENDING_COOKIE)?.value);
  const u = await usersReady();
  const a = p ? await u.account(p.name) : null;
  const envKey = p ? coachEnvKey(p.name) : null; // SUPER_ADMIN names this coaches' account: the env code counts
  const due = !!p && !!a && a.role !== "team" && a.role !== OPERATOR && (!!envKey || !!(await u.twoFactor(p.name))?.on);
  // expired, forged, no code due any more, or his password (or two-factor) changed since
  if (!p || !a || !due || a.version !== p.version) {
    if (jar.has(PENDING_COOKIE)) jar.delete(PENDING_COOKIE);
    return t.errors.codeExpired;
  }
  // only someone with the password gets here: his name is locked strictly (and the IP)
  const { guards, forget } = ownerGuards("totp", p.name, await clientKey());
  const g = await gate(guards);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  const ok = await checkSecondFactor(u, p.name, String(form.get("code") ?? ""), Date.now(), envKey);
  if (!ok) { await slow(); return t.errors.wrongCode; } // gate() already counted it
  await g.passed(forget);
  jar.delete(PENDING_COOKIE);
  await startSession(p.name, a.version);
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
   is taken or the account can't be saved, so one link makes one account. Rate-limited per
   IP, the token is a secret. */
export async function acceptInvite(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const name = String(form.get("name") ?? "").trim().toLowerCase();
  const pass = String(form.get("pass") ?? ""), pass2 = String(form.get("pass2") ?? "");
  if (!NAME_RE.test(name)) return t.errors.nameRule;
  if (name === TEAM_NAME || reservedName(name)) return t.errors.nameTaken; // the operator's name (SUPER_ADMIN) is never a trainer's
  const bad = passwordProblem(pass, name, t);
  if (bad) return bad;
  if (pass !== pass2) return t.errors.passwordsDiffer;
  const g = await gate([{ key: "invite:ip:" + await clientKey(), limit: LIMITS.name * 2 }]);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  const token = String(form.get("token") ?? "");
  const taken = INVITE_TOKEN_RE.test(token) ? await invites().use(token, name) : null;
  if (!taken) { await slow(); return t.errors.inviteInvalid; } // gate() already counted it
  await g.passed([]);
  let version: number | null;
  try {
    version = await (await usersReady()).add(name, await hashPassword(pass), "admin");
  } catch (e) {
    await invites().release(taken).catch(() => {}); // a failed save must not use up the link
    throw e;
  }
  if (version == null) { await invites().release(taken); return t.errors.nameTaken; }
  await startSession(name, version);
  redirect("/");
}

export async function logout() {
  await endSession();
  redirect("/login");
}
