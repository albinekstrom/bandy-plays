"use server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { startSession, endSession } from "@/lib/auth";
import { usersReady, verifyLogin, hashPassword, needsRehash, normalEmail, NAME_RE, TEAM_NAME } from "@/lib/users";
import { passwordProblem } from "@/lib/password";
import { invites, INVITE_TOKEN_RE } from "@/lib/invites";
import { same, COOKIE_OPTIONS } from "@/lib/session";
import { PENDING_COOKIE, PENDING_MAX_AGE, checkPending, makePending, needsSecondFactor, superAdminConfig } from "@/lib/twofactor";
import { checkSecondFactor, loginNeedsCode } from "@/lib/mfa";
import { gate, clientKey, accountGuards, ownerGuards, LIMITS } from "@/lib/ratelimit";
import { getT } from "@/lib/i18n/server";
import { resetAllowed, sendReset, completeReset } from "@/lib/resets";
import { changeEmail, confirmEmail } from "@/lib/emails";
import { deliverReset, emailMails, later } from "@/lib/mail";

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
  const cred = NAME_RE.test(name) ? await u.credentials(name) : null;
  const ok = await verifyLogin(pass, cred?.hash); // an unknown name costs as much as an account
  if (!cred || !ok) { await slow(); return t.errors.wrongLogin; } // gate() already counted it
  await g.passed(forget); // the IP and the per-name ceiling keep their failures: one good login must not reset a guessing run
  // a hash at another scrypt cost than today's: the same password at today's cost, nobody logged out
  if (needsRehash(cred.hash)) await u.rehash(name, cred.hash, await hashPassword(pass)).catch(() => {});
  // two-factor (his own, or the super-admin's): a code first (/login/kod); no session until then
  if (loginNeedsCode(name, cred.twoFactor, superAdminConfig())) {
    (await cookies()).set(PENDING_COOKIE, makePending(name, cred.version), { ...COOKIE_OPTIONS, maxAge: PENDING_MAX_AGE });
    redirect("/login/kod");
  }
  // the version read with the hash we checked: a password changed meanwhile makes this cookie stale
  await startSession(name, cred.version);
  redirect("/");
}

/* The second step: a TOTP code or a backup code after the password (the pending cookie says
   whose). Wrong codes are rate-limited per account and per IP; a code works once. Only the
   super-admin's env-secret code marks the session as super-admin (twofactor.ts). */
export async function verifyCode(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const jar = await cookies();
  const p = checkPending(jar.get(PENDING_COOKIE)?.value);
  const cfg = superAdminConfig();
  const u = await usersReady();
  const a = p ? await u.account(p.name) : null;
  const due = !!p && !!a && a.role !== "team" && (needsSecondFactor(p.name, cfg) || !!(await u.twoFactor(p.name))?.on);
  // expired, forged, no code due any more, or his password (or two-factor) changed since
  if (!p || !a || !due || a.version !== p.version) {
    if (jar.has(PENDING_COOKIE)) jar.delete(PENDING_COOKIE);
    return t.errors.codeExpired;
  }
  // only someone with the password gets here: his name is locked strictly (and the IP)
  const { guards, forget } = ownerGuards("totp", p.name, await clientKey());
  const g = await gate(guards);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  const ok = await checkSecondFactor(u, p.name, String(form.get("code") ?? ""), cfg);
  if (!ok) { await slow(); return t.errors.wrongCode; } // gate() already counted it
  await g.passed(forget);
  jar.delete(PENDING_COOKIE);
  await startSession(p.name, a.version, ok.superAdmin ? { secondFactor: "verified" } : {});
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
  if (name === TEAM_NAME) return t.errors.nameTaken;
  const bad = passwordProblem(pass, name, t);
  if (bad) return bad;
  if (pass !== pass2) return t.errors.passwordsDiffer;
  const rawEmail = String(form.get("email") ?? "").trim();
  const email = rawEmail ? normalEmail(rawEmail) : null;
  if (rawEmail && !email) return t.errors.emailInvalid;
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
  // the address only counts once confirmed: a link goes to it (never says if it's taken)
  if (email) await changeEmail(name, email, { version }, emailMails(t)).catch(e => console.error("[invite] address:", (e as Error).message));
  await startSession(name, version);
  redirect("/");
}

/* "Glömt lösenordet?" (/login/glomt): the same answer at the same pace whether or not the
   account or address exists. Before the answer only the per-IP and per-text limits run
   (the same for every input); finding the account, the token and the mail all happen
   after the response (resets.ts), and their errors are only logged. */
export type ForgotResult = { ok: boolean; msg: string } | null;
export async function forgotPassword(_prev: ForgotResult, form: FormData): Promise<ForgotResult> {
  const t = await getT();
  const who = String(form.get("who") ?? "");
  if (!(await resetAllowed(who, await clientKey()))) return { ok: false, msg: t.errors.tooMany };
  later("reset", () => sendReset(who, (to, token) => deliverReset(t, to, token)));
  return { ok: true, msg: t.auth.forgotSent };
}

/* The confirmation link for an address (/login/bekrafta/<token>), by its button (a POST, so
   a mail scanner opening the link confirms nothing). */
export type ConfirmResult = { ok: boolean; msg: string } | null;
export async function confirmAddress(_prev: ConfirmResult, form: FormData): Promise<ConfirmResult> {
  const t = await getT();
  const r = await confirmEmail(String(form.get("token") ?? ""), await clientKey());
  if (!r.ok) { await slow(); return { ok: false, msg: r.limited ? t.errors.tooMany : t.errors.confirmInvalid }; }
  return { ok: true, msg: t.auth.confirmDone };
}

/* The link from the mail (/login/aterstall/<token>): a new password, and his code if his own
   two-factor is on. Every session ends; then this browser is signed in as at login: the
   super-admin still gives the env secret's code first (/login/kod). */
export async function resetPassword(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const f = (k: string) => String(form.get(k) ?? "");
  const r = await completeReset({ token: f("token"), pass: f("pass"), pass2: f("pass2"), code: f("code") }, await clientKey(), t);
  if (!r.ok) return r.msg;
  if (r.codeStep) {
    (await cookies()).set(PENDING_COOKIE, makePending(r.name, r.version), { ...COOKIE_OPTIONS, maxAge: PENDING_MAX_AGE });
    redirect("/login/kod");
  }
  await startSession(r.name, r.version);
  redirect("/");
}

export async function logout() {
  await endSession();
  redirect("/login");
}
