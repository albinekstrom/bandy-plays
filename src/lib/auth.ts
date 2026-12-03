import "server-only";
import { cookies } from "next/headers";
import { COOKIE, COOKIE_OPTIONS, DEV_NO_LOGIN, checkToken, makeToken, type Session } from "./session";
import { usersReady, verifyLogin, SEED_NAME, OPERATOR, NAME_RE, type Role, type UserStore } from "./users";
import { PENDING_COOKIE } from "./twofactor";
import { store } from "./store";
import { accountFlags } from "./accountflags";

/** A signed-in user of the coaches' app: his account, its role and the team he works in
    (users.teamOf). Every team-scoped read and write uses this team. */
export type Me = { name: string; role: Role; team: string };

/** The coaches' app user for a checked session cookie: the account must exist at that
    session version, must not be the operator (/platform has its own sign-in, platform.ts;
    here he counts as signed out, so he sees no team and no plays) and must be in a team
    (an account without one is signed out too). */
export async function sessionUser(s: Session | null, u: UserStore): Promise<Me | null> {
  if (!s) return null;
  const [a, found] = await Promise.all([u.account(s.name), u.teamOf(s.name)]);
  if (!a || a.version !== s.version || a.role === OPERATOR) return null;
  let team = found;
  // a coach account an older deployment made after this instance migrated (during a deploy):
  // migrateTeams() again puts it in the first team, but only while that is the only team
  if (!team && (a.role === "admin" || a.role === "player")) {
    await u.migrateTeams();
    team = await u.teamOf(s.name);
  }
  return team ? { name: s.name, role: a.role, team } : null;
}

/** The logged-in user and his role, from the database on every call, so a changed
    role counts at once and a session ended elsewhere (password change, "Logga ut
    överallt", removed account) is refused. Every route handler, server action and
    page that shows data checks this; the proxy only checks the signature. */
export async function currentUser(): Promise<Me | null> {
  const s = await checkToken((await cookies()).get(COOKIE)?.value);
  const me = await sessionUser(s, await usersReady());
  if (me) return me;
  if (DEV_NO_LOGIN) return devUser();
  return null;
}

/** Local dev without login: the seed account, else the first admin. null when the file
    store has no admin yet; then /login is shown instead of bouncing back to /. Never the
    operator. */
export async function devUser(): Promise<Me | null> {
  if (!DEV_NO_LOGIN) return null;
  const u = await usersReady();
  const a = await u.account(SEED_NAME);
  const name = a && a.role !== OPERATOR ? SEED_NAME : (await u.list()).find(x => x.role === "admin")?.name;
  const role = name ? (await u.account(name))?.role : undefined;
  const team = name ? await u.teamOf(name) : null;
  return name && role && team ? { name, role, team } : null;
}

/** The coaches' password check (/login): the account's credentials when `pass` is right,
    else null. The scrypt check runs for every name (unknown ones against a dummy hash), and
    an operator gets the same null as a wrong password: he can't sign in here. */
export async function coachLogin(u: UserStore, name: string, pass: string) {
  const cred = NAME_RE.test(name) ? await u.credentials(name) : null;
  const ok = await verifyLogin(pass, cred?.hash); // an unknown name costs as much as an account
  if (cred && ok && cred.role !== OPERATOR && (await accountFlags().locked(name))) return null; // locked on /platform
  return cred && ok && cred.role !== OPERATOR ? cred : null;
}

/** May this user see the play? Only a play of his own team, and on the team login only one
    shared with it ("Dela"). Checked wherever a play or its comments are read. Never the
    operator. */
export async function canSee(me: Me | null, playId: string) {
  if (!me || me.role === OPERATOR || !me.team) return false;
  if (!(await store(me.team).has(playId))) return false;
  if (me.role !== "team") return true;
  return (await (await usersReady()).teamPlays(me.team)).includes(playId);
}

/** The plays in `list` (his team's, store(me.team).list()) this user may see: on the team
    login only those shared with it; none for the operator. */
export async function visible<P extends { id: string }>(me: Me, list: P[]): Promise<P[]> {
  if (me.role === OPERATOR || !me.team) return [];
  if (me.role !== "team") return list;
  const shared = new Set(await (await usersReady()).teamPlays(me.team));
  return list.filter(p => shared.has(p.id));
}

/** The play as this user may get it: the share link (a no-login link that outlives the
    team's access) only for admins. Every place that sends a play to a browser uses this. */
export function forViewer<P extends { shareToken?: string | null }>(play: P, me: { role: Role }): P {
  return me.role === "admin" ? play : { ...play, shareToken: null };
}

/** The signed-in trainer (an admin; his `team` is where his writes go), or null. */
export async function currentAdmin(): Promise<Me | null> {
  const me = await currentUser();
  return me?.role === "admin" ? me : null;
}

/** Set the session cookie for `name` at `version`, which must come from the same read or
    write that checked or changed his password (server actions only). Every coaches' session
    starts here: a locked account (/platform) gets none, and the sign-in is recorded. Locking
    also ends its sessions (accountflags.ts), so a cookie made just before is refused too.
    false: no session (locked); the caller shows its ordinary failure, never "locked". */
export async function startSession(name: string, version: number): Promise<boolean> {
  const flags = accountFlags();
  if (await flags.locked(name)) return false;
  (await cookies()).set(COOKIE, await makeToken(name, version), COOKIE_OPTIONS);
  await flags.touch(name).catch(e => console.error("last_login_at: could not write", e)); // never costs the sign-in
  return true;
}

export async function endSession() {
  const jar = await cookies();
  jar.delete(COOKIE);
  if (jar.has(PENDING_COOKIE)) jar.delete(PENDING_COOKIE);
}
