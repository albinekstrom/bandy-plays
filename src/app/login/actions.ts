"use server";
import { redirect } from "next/navigation";
import { startSession, endSession } from "@/lib/auth";
import { usersReady, hashPassword, checkPassword, NAME_RE, TEAM_NAME } from "@/lib/users";
import { same } from "@/lib/session";
import { passwordProblem } from "@/lib/password";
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
  // the version read with the hash we checked: a password changed meanwhile makes this cookie stale
  await startSession(name, cred.version);
  redirect("/");
}

/* Anyone with the team code can make their own account. */
export async function register(_prev: string | null, form: FormData): Promise<string | null> {
  const t = await getT();
  const u = await usersReady();
  const g = await gate([{ key: "code:ip:" + await clientKey(), limit: LIMITS.name * 2 }]);
  if (g.wait) { await slow(); return t.errors.tooMany; }
  const code = await u.teamCode();
  // codes are shown in capitals, so "k7m4qx9p" counts too; older codes keep their exact case
  const given = String(form.get("code") ?? "").trim();
  const codeOk = !!code && ((await checkPassword(given, code)) || (given !== given.toUpperCase() && await checkPassword(given.toUpperCase(), code)));
  if (!codeOk) { await slow(); return t.errors.wrongTeamCode; } // gate() already counted it
  await g.passed([]);
  const name = String(form.get("name") ?? "").trim().toLowerCase();
  const pass = String(form.get("pass") ?? ""), pass2 = String(form.get("pass2") ?? "");
  if (!NAME_RE.test(name)) return t.errors.nameRule;
  if (name === TEAM_NAME) return t.errors.nameTaken;
  const bad = passwordProblem(pass, name, t);
  if (bad) return bad;
  if (pass !== pass2) return t.errors.passwordsDiffer;
  const version = await u.add(name, await hashPassword(pass), "player");
  if (version == null) return t.errors.nameTaken;
  await startSession(name, version);
  redirect("/");
}

/* The team link (/lag/<token>): log in to the shared team account. Rate-limited per IP
   like the team code, since the token is a secret too. */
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

export async function logout() {
  await endSession();
  redirect("/login");
}
