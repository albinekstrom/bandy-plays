import "server-only";
import { cookies } from "next/headers";
import { COOKIE, COOKIE_OPTIONS, DEV_NO_LOGIN, checkToken, makeToken, type Session } from "./session";
import { usersReady, verifyLogin, SEED_NAME, OPERATOR, NAME_RE, type Role, type UserStore } from "./users";
import { PENDING_COOKIE } from "./twofactor";

/** The coaches' app user for a checked session cookie: the account must exist at that
    session version and must not be the operator (/platform has its own sign-in, platform.ts;
    here he counts as signed out, so he sees no team and no plays). */
export async function sessionUser(s: Session | null, u: UserStore): Promise<{ name: string; role: Role } | null> {
  if (!s) return null;
  const a = await u.account(s.name);
  return a && a.version === s.version && a.role !== OPERATOR ? { name: s.name, role: a.role } : null;
}

/** The logged-in user and his role, from the database on every call, so a changed
    role counts at once and a session ended elsewhere (password change, "Logga ut
    överallt", removed account) is refused. Every route handler, server action and
    page that shows data checks this; the proxy only checks the signature. */
export async function currentUser(): Promise<{ name: string; role: Role } | null> {
  const s = await checkToken((await cookies()).get(COOKIE)?.value);
  const me = await sessionUser(s, await usersReady());
  if (me) return me;
  if (DEV_NO_LOGIN) return devUser();
  return null;
}

/** Local dev without login: the seed account, else the first admin. null when the file
    store has no admin yet; then /login is shown instead of bouncing back to /. Never the
    operator. */
export async function devUser(): Promise<{ name: string; role: Role } | null> {
  if (!DEV_NO_LOGIN) return null;
  const u = await usersReady();
  const a = await u.account(SEED_NAME);
  if (a && a.role !== OPERATOR) return { name: SEED_NAME, role: a.role };
  const admin = (await u.list()).find(x => x.role === "admin");
  return admin ? { name: admin.name, role: admin.role } : null;
}

/** The coaches' password check (/login): the account's credentials when `pass` is right,
    else null. The scrypt check runs for every name (unknown ones against a dummy hash), and
    an operator gets the same null as a wrong password: he can't sign in here. */
export async function coachLogin(u: UserStore, name: string, pass: string) {
  const cred = NAME_RE.test(name) ? await u.credentials(name) : null;
  const ok = await verifyLogin(pass, cred?.hash); // an unknown name costs as much as an account
  return cred && ok && cred.role !== OPERATOR ? cred : null;
}

type Me = { name: string; role: Role };

/** May this user see the play? The team login sees only the plays shared with the team
    ("Dela"); everyone else sees all. Checked wherever a play is read. Never the operator. */
export async function canSee(me: Me | null, playId: string) {
  if (!me || me.role === OPERATOR) return false;
  if (me.role !== "team") return true;
  return (await (await usersReady()).teamPlays()).includes(playId);
}

/** The plays in `list` this user may see (none for the operator). */
export async function visible<P extends { id: string }>(me: Me, list: P[]): Promise<P[]> {
  if (me.role === OPERATOR) return [];
  if (me.role !== "team") return list;
  const shared = new Set(await (await usersReady()).teamPlays());
  return list.filter(p => shared.has(p.id));
}

/** The play as this user may get it: the share link (a no-login link that outlives the
    team's access) only for admins. Every place that sends a play to a browser uses this. */
export function forViewer<P extends { shareToken?: string | null }>(play: P, me: { role: Role }): P {
  return me.role === "admin" ? play : { ...play, shareToken: null };
}

export async function isAdmin() {
  return (await currentUser())?.role === "admin";
}

/** Set the session cookie for `name` at `version`, which must come from the same read or
    write that checked or changed his password (server actions only). */
export async function startSession(name: string, version: number) {
  (await cookies()).set(COOKIE, await makeToken(name, version), COOKIE_OPTIONS);
}

export async function endSession() {
  const jar = await cookies();
  jar.delete(COOKIE);
  if (jar.has(PENDING_COOKIE)) jar.delete(PENDING_COOKIE);
}
