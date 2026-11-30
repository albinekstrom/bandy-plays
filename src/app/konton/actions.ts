"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAdmin, currentUser, startSession, endSession } from "@/lib/auth";
import { randomBytes } from "node:crypto";
import { usersReady, hashPassword, checkPassword, TEAM_NAME, MAX_TEAM_NAME, type Role } from "@/lib/users";
import { passwordProblem } from "@/lib/password";
import { gate, forgetName, LIMITS } from "@/lib/ratelimit";
import { getT } from "@/lib/i18n/server";
import type { Dict } from "@/lib/i18n/sv";

export type Result = { ok: boolean; msg: string } | null;

const notLoggedIn = (t: Dict) => ({ ok: false, msg: t.errors.notLoggedIn });

/** The new password from the form (pass + pass2), or what is wrong with it. */
function newPassword(form: FormData, name: string, t: Dict): { pass: string } | { msg: string } {
  const pass = String(form.get("pass") ?? ""), pass2 = String(form.get("pass2") ?? "");
  const bad = passwordProblem(pass, name, t);
  if (bad) return { msg: bad };
  if (pass !== pass2) return { msg: t.errors.passwordsDiffer };
  return { pass };
}


/** Is `given` my current password? Rate-limited per account. The session version read
    with the hash it was checked against, so the change that follows is made only if
    nothing (a reset, "log out everywhere") happened in between. Any length is checked:
    older passwords may be longer than today's limit. */
async function currentPassword(me: string, given: string, t: Dict): Promise<{ version: number } | { msg: string }> {
  const key = "pw:name:" + me;
  const g = await gate([{ key, limit: LIMITS.name }]);
  if (g.wait) return { msg: t.errors.tooMany };
  const cred = await (await usersReady()).credentials(me);
  if (!cred || !(await checkPassword(given, cred.hash))) {
    // gate() already counted it
    await new Promise(r => setTimeout(r, 600));
    return { msg: t.errors.wrongCurrentPassword };
  }
  await g.passed([key]);
  return { version: cred.version };
}

/** An admin may reset or remove a player who is not himself (admins are made players first).
    The version and role seen here are checked again by the write itself. */
async function playerToManage(form: FormData, t: Dict): Promise<{ name: string; version: number } | { msg: string }> {
  const me = await currentUser();
  if (me?.role !== "admin") return { msg: t.errors.onlyAdmin };
  const name = String(form.get("name") ?? "");
  if (name === me.name) return { msg: t.errors.ownAccountBelow };
  const a = await (await usersReady()).account(name);
  if (!a) return { msg: t.errors.noSuchAccount };
  if (a.role !== "player") return { msg: t.errors.makePlayerFirst };
  return { name, version: a.version };
}

export async function changePassword(_prev: Result, form: FormData): Promise<Result> {
  const t = await getT();
  const me = (await currentUser())?.name;
  if (!me) return notLoggedIn(t);
  const cur = await currentPassword(me, String(form.get("old") ?? ""), t);
  if ("msg" in cur) return { ok: false, msg: cur.msg };
  const pw = newPassword(form, me, t);
  if ("msg" in pw) return { ok: false, msg: pw.msg };
  // only over the version whose password was just checked: a reset or "log out everywhere"
  // in between wins. Ends every other session; this browser gets the version written here.
  const r = await (await usersReady()).setHash(me, await hashPassword(pw.pass), { version: cur.version });
  if (!r.ok) return r.why === "changed" ? { ok: false, msg: t.errors.accountChanged } : notLoggedIn(t);
  await startSession(me, r.version);
  return { ok: true, msg: t.accounts.changed };
}

/* Admin: a new password for a player who forgot his. His sessions end. */
export async function resetPassword(_prev: Result, form: FormData): Promise<Result> {
  const t = await getT();
  const who = await playerToManage(form, t);
  if ("msg" in who) return { ok: false, msg: who.msg };
  const pw = newPassword(form, who.name, t);
  if ("msg" in pw) return { ok: false, msg: pw.msg };
  // only if he is still the same player (not promoted, not changed) when it is written
  const r = await (await usersReady()).setHash(who.name, await hashPassword(pw.pass), { version: who.version, role: "player" });
  if (!r.ok) return { ok: false, msg: r.why === "missing" ? t.errors.noSuchAccount : t.errors.accountChanged };
  await forgetName(who.name); // a locked-out player can log in with the new password at once
  return { ok: true, msg: t.accounts.passwordReset(who.name.toUpperCase()) };
}

/* Admin: remove a player's account. */
export async function removeUser(_prev: Result, form: FormData): Promise<Result> {
  const t = await getT();
  const who = await playerToManage(form, t);
  if ("msg" in who) return { ok: false, msg: who.msg };
  const r = await (await usersReady()).remove(who.name, { version: who.version, role: "player" });
  if (!r.ok) return { ok: false, msg: r.why === "missing" ? t.errors.noSuchAccount : r.why === "changed" ? t.errors.accountChanged : t.errors.accountIsAdmin };
  await forgetName(who.name);
  revalidatePath("/konton");
  return { ok: true, msg: t.accounts.removed(who.name.toUpperCase()) };
}

/* Admin: the team's name, shown on the home page and the team link. */
export async function setTeamName(_prev: Result, form: FormData): Promise<Result> {
  const t = await getT();
  if (!(await isAdmin())) return { ok: false, msg: t.errors.onlyAdmin };
  const name = String(form.get("name") ?? "").replace(/\s+/g, " ").trim();
  if (!name || name.length > MAX_TEAM_NAME || /[\u0000-\u001f\u007f]/.test(name)) return { ok: false, msg: t.errors.teamNameRule(MAX_TEAM_NAME) };
  await (await usersReady()).setTeamName(name);
  revalidatePath("/", "layout");
  return { ok: true, msg: t.accounts.teamNameSaved };
}

/* Admin: make someone admin or player. There is always at least one admin. */
export async function setUserRole(form: FormData) {
  const me = await currentUser();
  if (me?.role !== "admin") return;
  const name = String(form.get("name") ?? ""), role: Role = form.get("role") === "admin" ? "admin" : "player";
  if ((await (await usersReady()).account(name))?.role === "team") return; // the team account stays what it is
  // the store refuses (atomically) to demote the last admin; a new role also starts new sessions
  const r = await (await usersReady()).setRole(name, role);
  if (r.ok && name === me.name) await startSession(name, r.version);
  revalidatePath("/konton");
}

/* End every session of mine, this one too. */
export async function logoutEverywhere() {
  const me = await currentUser();
  // on the shared team account this would log out the whole team: only this browser
  if (me && me.role !== "team") await (await usersReady()).bump(me.name);
  await endSession();
  redirect("/login");
}

/* ---------- the team login: one shared, read-only account and a link that logs in to it ---------- */

const newLink = () => randomBytes(18).toString("base64url");

/* Admin: create the team account (if needed) and a link to it. */
async function openTeamLogin(): Promise<Result> {
  const t = await getT();
  if (!(await isAdmin())) return { ok: false, msg: t.errors.onlyAdmin };
  const u = await usersReady();
  const a = await u.account(TEAM_NAME);
  if (a && a.role !== "team") return { ok: false, msg: t.errors.teamNameTaken(TEAM_NAME.toUpperCase()) };
  // a password nobody knows: the account is only reached through the link
  if (!a && (await u.add(TEAM_NAME, await hashPassword(newLink()), "team")) == null) return { ok: false, msg: t.errors.teamNameTaken(TEAM_NAME.toUpperCase()) };
  if (!(await u.teamLink())) await u.setTeamLink(newLink());
  revalidatePath("/konton");
  return { ok: true, msg: t.accounts.teamOpened };
}

/* Admin: a new link. The old one stops working and everyone on the team account is logged out. */
async function renewTeamLink(): Promise<Result> {
  const t = await getT();
  if (!(await isAdmin())) return { ok: false, msg: t.errors.onlyAdmin };
  const u = await usersReady();
  if ((await u.account(TEAM_NAME))?.role !== "team") return { ok: false, msg: t.errors.noSuchAccount };
  await u.setTeamLink(newLink());
  await u.bump(TEAM_NAME);
  revalidatePath("/konton");
  return { ok: true, msg: t.accounts.teamRenewed };
}

/* Admin: close the team login. The link stops working, the account goes and with it every
   session on it. Comments written on it stay. */
async function closeTeamLogin(): Promise<Result> {
  const t = await getT();
  if (!(await isAdmin())) return { ok: false, msg: t.errors.onlyAdmin };
  const u = await usersReady();
  await u.setTeamLink(null);
  const a = await u.account(TEAM_NAME);
  if (a?.role === "team") await u.remove(TEAM_NAME, { version: a.version, role: "team" });
  revalidatePath("/konton");
  return { ok: true, msg: t.accounts.teamClosed };
}

/* The team login form: open, renew or close (each checks admin itself). */
export async function teamLogin(_prev: Result, form: FormData): Promise<Result> {
  const what = form.get("do");
  return what === "renew" ? renewTeamLink() : what === "close" ? closeTeamLogin() : openTeamLogin();
}
