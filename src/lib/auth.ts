import "server-only";
import { cookies } from "next/headers";
import { COOKIE, COOKIE_OPTIONS, DEV_NO_LOGIN, checkToken, makeToken } from "./session";
import { usersReady, SEED_NAME, type Role } from "./users";

/** The logged-in user and his role, from the database on every call, so a changed
    role counts at once and a session ended elsewhere (password change, "Logga ut
    överallt", removed account) is refused. Every route handler, server action and
    page that shows data checks this; the proxy only checks the signature. */
export async function currentUser(): Promise<{ name: string; role: Role } | null> {
  const s = await checkToken((await cookies()).get(COOKIE)?.value);
  const u = await usersReady();
  if (s) {
    const a = await u.account(s.name);
    if (a && a.version === s.version) return { name: s.name, role: a.role };
  }
  if (DEV_NO_LOGIN) return devUser();
  return null;
}

/** Local dev without login: the seed account, else the first admin. null when the file
    store has no admin yet; then /login is shown instead of bouncing back to /. */
export async function devUser(): Promise<{ name: string; role: Role } | null> {
  if (!DEV_NO_LOGIN) return null;
  const u = await usersReady();
  const a = await u.account(SEED_NAME);
  if (a) return { name: SEED_NAME, role: a.role };
  const admin = (await u.list()).find(x => x.role === "admin");
  return admin ? { name: admin.name, role: admin.role } : null;
}

type Me = { name: string; role: Role };

/** May this user see the play? The team login sees only the plays shared with the team
    ("Dela"); everyone else sees all. Checked wherever a play is read. */
export async function canSee(me: Me | null, playId: string) {
  if (!me) return false;
  if (me.role !== "team") return true;
  return (await (await usersReady()).teamPlays()).includes(playId);
}

/** The plays in `list` this user may see. */
export async function visible<P extends { id: string }>(me: Me, list: P[]): Promise<P[]> {
  if (me.role !== "team") return list;
  const shared = new Set(await (await usersReady()).teamPlays());
  return list.filter(p => shared.has(p.id));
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
  (await cookies()).delete(COOKIE);
}
