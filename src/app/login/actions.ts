"use server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { startSession, endSession, coachLogin } from "@/lib/auth";
import { usersReady, hashPassword, needsRehash, normalEmail, TEAM_NAME, OPERATOR } from "@/lib/users";
import { passwordProblem } from "@/lib/password";
import { invites, INVITE_TOKEN_RE } from "@/lib/invites";
import { COOKIE_OPTIONS } from "@/lib/session";
import { PENDING_COOKIE, PENDING_MAX_AGE, checkPending, makePending } from "@/lib/twofactor";
import { checkSecondFactor } from "@/lib/mfa";
import { reservedName, coachEnvKey, coachNeedsCode } from "@/lib/platform";
import { gate, clientKey, accountGuards, ownerGuards, LIMITS } from "@/lib/ratelimit";
import { getT } from "@/lib/i18n/server";
import { resetAllowed, sendReset, completeReset, signInAfterReset } from "@/lib/resets";
import { changeEmail, confirmEmail } from "@/lib/emails";
import { deliverReset, emailMails, later } from "@/lib/mail";
import { marketing } from "@/lib/marketing";
import { accountKeyGuards, loginInput, limitName, resolveCoach } from "@/lib/clubLogin";
import { CLUB_COOKIE, MAX_DISPLAY, clubByLabel, clubChoices, displayKey, nameCandidates, normalDisplay } from "@/lib/coachNames";

const slow = () => new Promise(r => setTimeout(r, 600)); // makes guessing slower

/* Klubb + Namn (a display name, or the internal name) + Lösenord, or a confirmed e-mail
   address + Lösenord (clubLogin.ts). Every failure is the same answer at the same pace. */
export async function login(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const u = await usersReady();
  const input = loginInput(form);
  const pass = String(form.get("pass") ?? "");
  // per IP, per typed name+IP and per typed name (club + name, or the address; known or not,
  // so the answer never tells which exist)
  const { guards, forget } = accountGuards("login", limitName(input), await clientKey());
  const g = await gate(guards);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  // the account it names (internal name), or null; the same lookups run either way
  const found = await resolveCoach(u, input);
  // and per account, whichever of its handles was typed (else per typed key: the same counts)
  const acct = accountKeyGuards(found, input, await clientKey());
  const ga = await gate(acct.guards);
  if (ga.wait) { await slow(); return t.errors.tooMany; }
  const name = found ?? "";
  // an unknown name costs as much as an account; the operator (/platform) is refused like a wrong password
  const cred = await coachLogin(u, name, pass);
  if (!cred) { await slow(); return input.by === "email" ? t.errors.wrongEmailLogin : t.errors.wrongLogin; } // gate() already counted it
  // the IP and the per-name ceilings keep their failures: one good login must not reset a guessing run
  await g.passed(forget);
  await ga.passed(acct.forget);
  // this browser remembers the club for the next login
  if (input.by === "club") {
    const club = clubByLabel(clubChoices(await u.loginClubs()), input.club);
    if (club) (await cookies()).set(CLUB_COOKIE, club.id, COOKIE_OPTIONS);
  }
  // a hash at another scrypt cost than today's: the same password at today's cost, nobody logged out
  if (needsRehash(cred.hash)) await u.rehash(name, cred.hash, await hashPassword(pass)).catch(() => {});
  // his own two-factor, or the SUPER_ADMIN_TOTP code if SUPER_ADMIN names him: a code first (/login/kod); no session until then
  if (coachNeedsCode(name, cred.twoFactor)) {
    (await cookies()).set(PENDING_COOKIE, makePending(name, cred.version), { ...COOKIE_OPTIONS, maxAge: PENDING_MAX_AGE });
    redirect("/login/kod");
  }
  // the version read with the hash we checked: a password changed meanwhile makes this cookie stale
  if (!(await startSession(name, cred.version))) { await slow(); return t.errors.wrongLogin; } // locked meanwhile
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
  // locked on /platform meanwhile: the same answer as a failed login
  if (!(await startSession(p.name, a.version))) { await slow(); return t.errors.wrongLogin; }
  redirect("/");
}

/* The team link (/lag/<token>): log in to the shared account of the team whose link it is
   (the first team's is TEAM_NAME). Rate-limited per IP, since the token is a secret. */
export async function joinTeam(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const g = await gate([{ key: "team:ip:" + await clientKey(), limit: LIMITS.name * 2 }]);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  const u = await usersReady();
  const team = await u.teamByLink(String(form.get("token") ?? "")); // compared in constant time
  const a = team ? await u.teamAccount(team) : null;
  if (!team || !a || (await u.teamOf(a.name)) !== team) { await slow(); return t.errors.teamLinkInvalid; } // gate() already counted it
  await g.passed([]);
  // the team account locked on /platform: the same answer as a link that doesn't work
  if (!(await startSession(a.name, a.version))) { await slow(); return t.errors.teamLinkInvalid; }
  redirect("/");
}

/* An invite (/inbjudan/<token>): a trainer makes his own account, an admin in the team. He
   gives a display name (Namn, unique among the coaches of the team's club, coachNames.ts);
   the internal name is made from it (nameCandidates) and never shown. The invite is taken
   atomically before the account is made, and given back if a name is taken or the account
   can't be saved, so one link makes one account. Rate-limited per IP, the token is a secret. */
export async function acceptInvite(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const display = normalDisplay(String(form.get("name") ?? ""));
  const pass = String(form.get("pass") ?? ""), pass2 = String(form.get("pass2") ?? "");
  if (!display) return t.errors.displayRule(MAX_DISPLAY);
  const bad = passwordProblem(pass, display, t);
  if (bad) return bad;
  if (pass !== pass2) return t.errors.passwordsDiffer;
  // every trainer account has an address (pending until its link is used)
  const rawEmail = String(form.get("email") ?? "").trim();
  if (!rawEmail) return t.errors.emailRequired;
  const email = normalEmail(rawEmail);
  if (!email) return t.errors.emailInvalid;
  const g = await gate([{ key: "invite:ip:" + await clientKey(), limit: LIMITS.name * 2 }]);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  // the token first: without a live invite nothing about accounts is looked up
  const token = String(form.get("token") ?? "");
  if (!INVITE_TOKEN_RE.test(token) || !(await invites().valid(token))) { await slow(); return t.errors.inviteInvalid; } // gate() already counted it
  const u = await usersReady();
  // internal names to try (always with a random part, nameCandidates); the team account's and
  // the operator's (SUPER_ADMIN) are never a trainer's
  const free: string[] = [];
  for (const c of nameCandidates(display)) {
    if (c !== TEAM_NAME && !reservedName(c) && !(await u.account(c))) free.push(c);
  }
  if (!free.length) return t.errors.nameTaken;
  const taken = await invites().use(token, free[0]);
  if (!taken) { await slow(); return t.errors.inviteInvalid; } // used meanwhile
  await g.passed([]);
  let made: Awaited<ReturnType<typeof u.addCoach>> = { ok: false, why: "name" };
  let name = free[0];
  try {
    // the account, its display name in the team's club and its membership, in one write; a
    // name another invite took meanwhile: the next candidate
    const club = (await u.team(taken.team))?.clubId ?? null;
    const hash = await hashPassword(pass);
    for (const c of free) {
      name = c;
      made = await u.addCoach({ name, hash, team: taken.team, club, display, key: displayKey(display) });
      if (made.ok || made.why !== "name") break;
    }
  } catch (e) {
    await invites().release(taken.id).catch(() => {}); // a failed save must not use up the link
    throw e;
  }
  if (!made.ok) { await invites().release(taken.id); return made.why === "display" ? t.errors.displayTaken : t.errors.nameTaken; }
  const version = made.version;
  // the address only counts once confirmed: a link goes to it (never says if it's taken)
  // (if this fails, the home page asks for it: needsEmail)
  await changeEmail(name, email, { version }, emailMails(t)).catch(e => console.error("[invite] address:", (e as Error).message));
  // a ticked "news from Lovtac" box: his yes, with the wording he was shown
  if (form.get("marketing") === "on") await marketing().set(name, t.marketing.optIn).catch(e => console.error("[invite] consent:", (e as Error).message));
  if (!(await startSession(name, version))) redirect("/login"); // locked meanwhile: the account is made, sign in as usual
  redirect("/");
}

/* "Glömt lösenordet?" (/login/glomt): the same answer at the same pace whether or not the
   account or address exists. Before the answer only the per-IP and per-text limits run
   (the same for every input); finding the account, the token and the mail all happen
   after the response (resets.ts), and their errors are only logged. */
export type ForgotResult = { ok: boolean; msg: string } | null;
export async function forgotPassword(_prev: ForgotResult, form: FormData): Promise<ForgotResult> {
  const t = await getT();
  // e-post, or Klubb + Namn (clubLogin.ts); a form from before clubs sends one field, "who"
  const input = form.has("who") ? null : loginInput(form);
  const typed = input ? limitName(input) : String(form.get("who") ?? "");
  if (!(await resetAllowed(typed, await clientKey()))) return { ok: false, msg: t.errors.tooMany };
  later("reset", async () => {
    const who = input ? (input.by === "email" ? input.email : await resolveCoach(await usersReady(), input)) : String(form.get("who") ?? "");
    if (who) await sendReset(who, (to, token) => deliverReset(t, to, token));
  });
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
   two-factor is on. Every session ends; then this browser signs in the way /login does with
   the new password (signInAfterReset: coachLogin, coachNeedsCode), so the operator never gets
   a coaches' session and a coach SUPER_ADMIN names still gives the env code at /login/kod. */
export async function resetPassword(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const f = (k: string) => String(form.get(k) ?? "");
  const r = await completeReset({ token: f("token"), pass: f("pass"), pass2: f("pass2"), code: f("code") }, await clientKey(), t);
  if (!r.ok) return r.msg;
  const s = await signInAfterReset(r.name, f("pass"), r.codeChecked);
  if (!s) redirect("/login"); // the password is set; the account changed meanwhile: an ordinary login
  if (s.codeStep) {
    (await cookies()).set(PENDING_COOKIE, makePending(r.name, s.version), { ...COOKIE_OPTIONS, maxAge: PENDING_MAX_AGE });
    redirect("/login/kod");
  }
  if (!(await startSession(r.name, s.version))) { await slow(); return t.errors.wrongLogin; } // locked meanwhile
  redirect("/");
}

export async function logout() {
  await endSession();
  redirect("/login");
}
