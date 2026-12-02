import "server-only";
import { cookies } from "next/headers";
import { COOKIE, COOKIE_OPTIONS, DEV_NO_LOGIN, checkToken, makeToken } from "./session";
import { usersReady, SEED_NAME, type Role } from "./users";
import { PENDING_COOKIE, VERIFIED_COOKIE, flagOk, superAdminConfig, verifiedFlag } from "./twofactor";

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

/** The play as this user may get it: the share link (a no-login link that outlives the
    team's access) only for admins. Every place that sends a play to a browser uses this. */
export function forViewer<P extends { shareToken?: string | null }>(play: P, me: { role: Role }): P {
  return me.role === "admin" ? play : { ...play, shareToken: null };
}

export async function isAdmin() {
  return (await currentUser())?.role === "admin";
}

/** Set the session cookie for `name` at `version`, which must come from the same read or
    write that checked or changed his password (server actions only).
    secondFactor "verified": the super-admin just gave a correct TOTP code. "keep": a new
    session for the same logged-in account (password change) keeps a verified flag it had.
    Otherwise any verified flag is dropped. */
export async function startSession(name: string, version: number, opts: { secondFactor?: "verified" | "keep" } = {}) {
  const jar = await cookies();
  const old = jar.get(COOKIE)?.value;
  const token = await makeToken(name, version);
  jar.set(COOKIE, token, COOKIE_OPTIONS);
  const key = superAdminConfig()?.key;
  const verified = !!key && (opts.secondFactor === "verified" ||
    (opts.secondFactor === "keep" && (await checkToken(old))?.name === name && flagOk(old, jar.get(VERIFIED_COOKIE)?.value, key)));
  if (verified) jar.set(VERIFIED_COOKIE, verifiedFlag(token, key), COOKIE_OPTIONS);
  else if (jar.has(VERIFIED_COOKIE)) jar.delete(VERIFIED_COOKIE);
}

export async function endSession() {
  const jar = await cookies();
  jar.delete(COOKIE);
  for (const c of [VERIFIED_COOKIE, PENDING_COOKIE]) if (jar.has(c)) jar.delete(c);
}
