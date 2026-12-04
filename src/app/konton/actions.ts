"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentAdmin, currentUser, startSession, endSession } from "@/lib/auth";
import { randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { usersReady, hashPassword, checkPassword, normalEmail, TEAM_NAME, MAX_TEAM_NAME } from "@/lib/users";
import { FIRST_TEAM, newTeamAccountName } from "@/lib/teams";
import { resets } from "@/lib/resets";
import { changeEmail, confirmations } from "@/lib/emails";
import { emailMails } from "@/lib/mail";
import { marketing } from "@/lib/marketing";
import { store } from "@/lib/store";
import { invites } from "@/lib/invites";
import { siteUrl } from "@/lib/siteUrl";
import { passwordProblem } from "@/lib/password";
import { gate, forgetName, ownerGuards } from "@/lib/ratelimit";
import { base32Encode, otpauthUri, verifyTotp } from "@/lib/totp";
import { backupHash, checkSecondFactor, newBackupCodes, newTotpSecret, openSecret, sealSecret } from "@/lib/mfa";
import { getT } from "@/lib/i18n/server";
import { removalProblem } from "@/lib/accounts";
import { shownAs } from "@/lib/clubLogin";
import { MAX_DISPLAY, displayKey, normalDisplay } from "@/lib/coachNames";
import type { Dict } from "@/lib/i18n/sv";

export type Result = { ok: boolean; msg: string } | null;

const notLoggedIn = (t: Dict) => ({ ok: false, msg: t.errors.notLoggedIn });

/** The new password from the form (pass + pass2), or what is wrong with it. */
function newPassword(form: FormData, names: string[], t: Dict): { pass: string } | { msg: string } {
  const pass = String(form.get("pass") ?? ""), pass2 = String(form.get("pass2") ?? "");
  const bad = passwordProblem(pass, names, t);
  if (bad) return { msg: bad };
  if (pass !== pass2) return { msg: t.errors.passwordsDiffer };
  return { pass };
}


/** Is `given` my current password? Rate-limited per account. The session version read
    with the hash it was checked against, so the change that follows is made only if
    nothing (a reset, "log out everywhere") happened in between. Any length is checked:
    older passwords may be longer than today's limit. */
async function currentPassword(me: string, given: string, t: Dict): Promise<{ version: number } | { msg: string }> {
  const { guards, forget } = ownerGuards("pw", me);
  const g = await gate(guards);
  if (g.wait) return { msg: t.errors.tooMany };
  const cred = await (await usersReady()).credentials(me);
  if (!cred || !(await checkPassword(given, cred.hash))) {
    // gate() already counted it
    await new Promise(r => setTimeout(r, 600));
    return { msg: t.errors.wrongCurrentPassword };
  }
  await g.passed(forget);
  return { version: cred.version };
}

export async function changePassword(_prev: Result, form: FormData): Promise<Result> {
  const t = await getT();
  const me = (await currentUser())?.name;
  if (!me) return notLoggedIn(t);
  const cur = await currentPassword(me, String(form.get("old") ?? ""), t);
  if ("msg" in cur) return { ok: false, msg: cur.msg };
  const pw = newPassword(form, [me, await shownAs(await usersReady(), me)], t);
  if ("msg" in pw) return { ok: false, msg: pw.msg };
  // only over the version whose password was just checked: a reset or "log out everywhere"
  // in between wins. Ends every other session; this browser gets the version written here.
  const r = await (await usersReady()).setHash(me, await hashPassword(pw.pass), { version: cur.version });
  if (!r.ok) return r.why === "changed" ? { ok: false, msg: t.errors.accountChanged } : notLoggedIn(t);
  await startSession(me, r.version);
  return { ok: true, msg: t.accounts.changed };
}

/* My e-mail address (every trainer account has one: mail about the account, a password
   reset): set or change, with my current password, so nobody at an open laptop can move the
   account's reset links to an address of his own. It can't be removed here (removing the
   account removes it). Never on the team account. Older reset links stop working. */
export async function setEmail(_prev: Result, form: FormData): Promise<Result> {
  const t = await getT();
  const me = await currentUser();
  if (!me) return notLoggedIn(t);
  if (me.role === "team") return { ok: false, msg: t.errors.teamNoEmail };
  const raw = String(form.get("email") ?? "").trim();
  if (!raw) return { ok: false, msg: t.errors.emailRequired };
  const email = normalEmail(raw);
  if (!email) return { ok: false, msg: t.errors.emailInvalid };
  const cur = await currentPassword(me.name, String(form.get("pass") ?? ""), t);
  if ("msg" in cur) return { ok: false, msg: cur.msg };
  // a new address waits for its confirmation link; whether it is taken is never said
  const r = await changeEmail(me.name, raw, { version: cur.version, role: me.role }, emailMails(t));
  revalidatePath("/konton");
  switch (r) {
    case "sent": return { ok: true, msg: t.accounts.emailSent(email) };
    case "removed": return { ok: true, msg: t.accounts.emailRemoved };
    case "unchanged": return { ok: true, msg: t.accounts.emailUnchanged };
    case "invalid": return { ok: false, msg: t.errors.emailInvalid };
    case "changed": return { ok: false, msg: t.errors.accountChanged };
    default: return notLoggedIn(t);
  }
}

/* The home page's dialog for a trainer without an address (needsEmail): the same as
   setEmail, and a ticked "news from Lovtac" box records his yes (an unticked one changes
   nothing). Nothing is recorded when the address is refused. */
export async function addEmail(prev: Result, form: FormData): Promise<Result> {
  const r = await setEmail(prev, form);
  if (r?.ok && form.get("marketing") === "on") {
    const me = await currentUser();
    // a lost yes only means no news mail; the address stays saved
    if (me) await marketing().set(me.name, (await getT()).marketing.optIn).catch(e => console.error("[marketing] consent:", (e as Error).message));
  }
  revalidatePath("/");
  return r;
}

/* News mail from Lovtac (Inställningar): ticked records his yes with the wording shown,
   unticked withdraws it. No password: withdrawing must be as easy as giving. */
export async function setMarketing(_prev: Result, form: FormData): Promise<Result> {
  const t = await getT();
  const me = await currentUser();
  if (!me || me.role === "team") return notLoggedIn(t);
  const yes = form.get("marketing") === "on";
  if (!(await marketing().set(me.name, yes ? t.marketing.optIn : null))) return { ok: false, msg: t.errors.noSuchAccount };
  revalidatePath("/konton");
  return { ok: true, msg: yes ? t.marketing.on : t.marketing.off };
}

/* Remove an account: a trainer removes another trainer or an old player account of his own
   team, anyone removes their own; never the last trainer of a team (the store's guard),
   never by the team account. The removed account's sessions die with it (currentUser()
   finds no account), and so do its memberships. */
export async function removeAccount(_prev: Result, form: FormData): Promise<Result> {
  const t = await getT();
  const me = await currentUser();
  const name = String(form.get("name") ?? "");
  const u = await usersReady();
  // another team's account is one that isn't there
  const inTeam = !!me && (name === me.name || (await u.members(me.team)).some(x => x.name === name));
  const a = me && me.role !== "team" && inTeam ? await u.account(name) : null;
  const shown = a ? await shownAs(u, name) : name; // for the answer, read before the account goes
  const problem = removalProblem(me, a && { name, role: a.role });
  if (problem) return { ok: false, msg: problem === "notLoggedIn" ? t.errors.notLoggedIn : problem === "missing" ? t.errors.noSuchAccount : t.errors.onlyAdmin };
  const r = await u.remove(name, { version: a!.version, role: a!.role });
  if (!r.ok) return { ok: false, msg: r.why === "missing" ? t.errors.noSuchAccount : r.why === "changed" ? t.errors.accountChanged : t.errors.lastAdmin };
  await forgetName(name);
  // links must not reach a new account with the same name
  await resets().forget(name);
  await confirmations().forget(name);
  if (name === me!.name) {
    await endSession();
    redirect("/login");
  }
  revalidatePath("/konton");
  return { ok: true, msg: t.accounts.removed(shown) };
}

/* My display name (coachNames.ts): unique among the coaches of my team's club, as at the
   invite. Never on the team account. Sessions stay: it is no secret. */
export async function setDisplayName(_prev: Result, form: FormData): Promise<Result> {
  const t = await getT();
  const me = await currentUser();
  if (!me || me.role === "team") return notLoggedIn(t);
  const display = normalDisplay(String(form.get("name") ?? ""));
  if (!display) return { ok: false, msg: t.errors.displayRule(MAX_DISPLAY) };
  const u = await usersReady();
  const club = (await u.team(me.team))?.clubId ?? null;
  const r = await u.setDisplayName(me.name, club, display, displayKey(display));
  if (r !== "ok") return { ok: false, msg: r === "taken" ? t.errors.displayTaken : t.errors.noSuchAccount };
  revalidatePath("/", "layout");
  return { ok: true, msg: t.accounts.displaySaved };
}

/* Admin: his team's name, shown on the home page and the team link. */
export async function setTeamName(_prev: Result, form: FormData): Promise<Result> {
  const t = await getT();
  const me = await currentAdmin();
  if (!me) return { ok: false, msg: t.errors.onlyAdmin };
  const name = String(form.get("name") ?? "").replace(/\s+/g, " ").trim();
  if (!name || name.length > MAX_TEAM_NAME || /[\u0000-\u001f\u007f]/.test(name)) return { ok: false, msg: t.errors.teamNameRule(MAX_TEAM_NAME) };
  await (await usersReady()).setTeamName(me.team, name);
  revalidatePath("/", "layout");
  return { ok: true, msg: t.accounts.teamNameSaved };
}

/* End every session of mine, this one too. */
export async function logoutEverywhere() {
  const me = await currentUser();
  // on the shared team account this would log out the whole team: only this browser
  if (me && me.role !== "team") await (await usersReady()).bump(me.name);
  await endSession();
  redirect("/login");
}

/* ---------- the team login: one shared, read-only account per team and a link that logs in to it ---------- */

const newLink = () => randomBytes(18).toString("base64url");

/* Admin: create his team's account (if needed) and a link to it. The first team's account is
   TEAM_NAME; another team's gets a name of its own (newTeamAccountName), a member of that
   team only, so its link can only ever show that team's plays. */
async function openTeamLogin(): Promise<Result> {
  const t = await getT();
  const me = await currentAdmin();
  if (!me) return { ok: false, msg: t.errors.onlyAdmin };
  const u = await usersReady();
  // a password nobody knows: the account is only reached through the link
  if (!(await u.teamAccount(me.team))) {
    if (me.team === FIRST_TEAM) {
      const taken = t.errors.teamNameTaken(TEAM_NAME.toUpperCase());
      if (await u.account(TEAM_NAME)) return { ok: false, msg: taken };
      if ((await u.add(TEAM_NAME, await hashPassword(newLink()), "team", FIRST_TEAM)) == null) return { ok: false, msg: taken };
    } else {
      let made = false;
      for (let i = 0; i < 5 && !made; i++) made = (await u.add(newTeamAccountName(), await hashPassword(newLink()), "team", me.team)) != null;
      if (!made) return { ok: false, msg: t.errors.accountChanged };
    }
  }
  if (!(await u.teamLink(me.team))) await u.setTeamLink(me.team, newLink());
  revalidatePath("/konton");
  return { ok: true, msg: t.accounts.teamOpened };
}

/* Admin: a new link. The old one stops working and everyone on the team account is logged out. */
async function renewTeamLink(): Promise<Result> {
  const t = await getT();
  const me = await currentAdmin();
  if (!me) return { ok: false, msg: t.errors.onlyAdmin };
  const u = await usersReady();
  const a = await u.teamAccount(me.team);
  if (!a) return { ok: false, msg: t.errors.noSuchAccount };
  await u.setTeamLink(me.team, newLink());
  await u.bump(a.name);
  revalidatePath("/konton");
  return { ok: true, msg: t.accounts.teamRenewed };
}

/* Admin: close his team's login. The link stops working, the account goes and with it every
   session on it. Comments written on it stay. */
async function closeTeamLogin(): Promise<Result> {
  const t = await getT();
  const me = await currentAdmin();
  if (!me) return { ok: false, msg: t.errors.onlyAdmin };
  const u = await usersReady();
  await u.setTeamLink(me.team, null);
  const a = await u.teamAccount(me.team);
  if (a) await u.remove(a.name, { version: a.version, role: "team" });
  revalidatePath("/konton");
  return { ok: true, msg: t.accounts.teamClosed };
}

/* The team login form: open, renew or close (each checks admin itself). */
export async function teamLogin(_prev: Result, form: FormData): Promise<Result> {
  const what = form.get("do");
  return what === "renew" ? renewTeamLink() : what === "close" ? closeTeamLogin() : openTeamLogin();
}

/* Admin ("Dela"): the plays the team login sees, as ticked. Opens the team login if it is
   closed; an open link stays the same. The plays are shared as they are, so a change to one
   shows for the team at once. */
export async function shareWithTeam(_prev: Result, form: FormData): Promise<Result> {
  const t = await getT();
  const me = await currentAdmin();
  if (!me) return { ok: false, msg: t.errors.onlyAdmin };
  // only plays of his own team
  const exists = new Set((await store(me.team).list()).map(p => p.id));
  const ids = [...new Set(form.getAll("play").map(String))].filter(id => exists.has(id));
  const u = await usersReady();
  // open the team login first: if that fails, the ticked plays are not saved either
  const wasOpen = !!(await u.teamLink(me.team)) && !!(await u.teamAccount(me.team));
  if (!wasOpen) {
    const r = await openTeamLogin();
    if (!r?.ok) return r;
  }
  await u.setTeamPlays(me.team, ids);
  revalidatePath("/");
  return { ok: true, msg: t.share.saved(ids.length) };
}

/* ---------- invites: a one-time link for another trainer ---------- */

export type InviteResult = { ok: boolean; msg: string; url?: string; qr?: string } | null;

export async function createInvite(): Promise<InviteResult> {
  const t = await getT();
  const me = await currentUser();
  if (me?.role !== "admin") return { ok: false, msg: t.errors.onlyAdmin };
  const inv = await invites().create(me.name, me.team); // into his own team
  const url = await siteUrl(`/inbjudan/${inv.token}`);
  const qr = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  revalidatePath("/konton");
  return { ok: true, msg: t.invite.created, url, qr };
}

export async function withdrawInvite(form: FormData) {
  const me = await currentAdmin();
  if (!me) return;
  await invites().withdraw(String(form.get("id") ?? ""), me.team);
  revalidatePath("/konton");
}

/* ---------- two-factor: optional, for a trainer's own account (lib/mfa.ts) ---------- */

export type TwoFactorResult = { ok: boolean; msg: string; qr?: string; key?: string; codes?: string[] } | null;
const slowly = () => new Promise(r => setTimeout(r, 600));

/* Step 1: a new secret, kept (sealed) as a setup until a code from it confirms it. */
export async function startTwoFactor(): Promise<TwoFactorResult> {
  const t = await getT();
  const me = await currentUser();
  if (!me) return notLoggedIn(t);
  if (me.role !== "admin") return { ok: false, msg: t.errors.twoFactorOnlyTrainers };
  const key = newTotpSecret();
  if (!(await (await usersReady()).setupTwoFactor(me.name, sealSecret(key, me.name)))) return { ok: false, msg: t.errors.accountChanged };
  const secret = base32Encode(key);
  const qr = await QRCode.toString(otpauthUri(secret, await shownAs(await usersReady(), me.name), t.app.name), { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return { ok: true, msg: "", qr, key: secret.match(/.{1,4}/g)!.join(" ") };
}

/* Step 2: password and a code from the app switch it on. Ends other sessions; this browser
   gets a new one. The backup codes are returned once, only their hashes are kept. */
export async function enableTwoFactor(_prev: TwoFactorResult, form: FormData): Promise<TwoFactorResult> {
  const t = await getT();
  const me = await currentUser();
  if (!me) return notLoggedIn(t);
  if (me.role !== "admin") return { ok: false, msg: t.errors.twoFactorOnlyTrainers };
  const cur = await currentPassword(me.name, String(form.get("pass") ?? ""), t);
  if ("msg" in cur) return { ok: false, msg: cur.msg };
  const u = await usersReady();
  const tf = await u.twoFactor(me.name);
  const key = tf && !tf.on ? openSecret(tf.secret, me.name) : null;
  if (!tf?.secret || !key) return { ok: false, msg: t.errors.twoFactorRestart };
  const { guards, forget } = ownerGuards("totp", me.name);
  const g = await gate(guards);
  if (g.wait) return { ok: false, msg: t.errors.tooMany };
  const step = verifyTotp(key, String(form.get("code") ?? "").replace(/\s/g, ""), Date.now());
  if (step == null) { await slowly(); return { ok: false, msg: t.errors.wrongCode }; } // gate() already counted it
  await g.passed(forget);
  const codes = newBackupCodes();
  const r = await u.enableTwoFactor(me.name, tf.secret, step, codes.map(c => backupHash(me.name, c)!), { version: cur.version });
  if (!r.ok) return r.why === "changed" ? { ok: false, msg: t.errors.accountChanged } : notLoggedIn(t);
  await startSession(me.name, r.version);
  revalidatePath("/konton");
  return { ok: true, msg: t.twoFactor.enabled, codes };
}

/* Off: password and a code (from the app or a backup code). Ends other sessions. */
export async function disableTwoFactor(_prev: TwoFactorResult, form: FormData): Promise<TwoFactorResult> {
  const t = await getT();
  const me = await currentUser();
  if (!me) return notLoggedIn(t);
  if (me.role === "team") return { ok: false, msg: t.errors.twoFactorOnlyTrainers };
  const cur = await currentPassword(me.name, String(form.get("pass") ?? ""), t);
  if ("msg" in cur) return { ok: false, msg: cur.msg };
  const u = await usersReady();
  if (!(await u.twoFactor(me.name))?.on) return { ok: false, msg: t.errors.accountChanged };
  const { guards, forget } = ownerGuards("totp", me.name);
  const g = await gate(guards);
  if (g.wait) return { ok: false, msg: t.errors.tooMany };
  // only his own secret and backup codes (not the super-admin's env secret)
  if (!(await checkSecondFactor(u, me.name, String(form.get("code") ?? "")))) { await slowly(); return { ok: false, msg: t.errors.wrongCode }; } // gate() already counted it
  await g.passed(forget);
  const r = await u.disableTwoFactor(me.name, { version: cur.version });
  if (!r.ok) return r.why === "changed" ? { ok: false, msg: t.errors.accountChanged } : notLoggedIn(t);
  await startSession(me.name, r.version);
  revalidatePath("/konton");
  return { ok: true, msg: t.twoFactor.disabled };
}
