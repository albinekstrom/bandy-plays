"use server";
import { redirect } from "next/navigation";
import { startSession, endSession } from "@/lib/auth";
import { usersReady, checkPassword, NAME_RE, TEAM_NAME } from "@/lib/users";
import { same } from "@/lib/session";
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

export async function logout() {
  await endSession();
  redirect("/login");
}
