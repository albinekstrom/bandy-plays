"use server";
/* /platform's server actions. Each checks the platform session itself (currentOperator()):
   an action can be called from anywhere, and the page's check doesn't protect it. Every
   change is written to the audit log (platform_log). */
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { leads } from "@/lib/leads";
import { usersReady, MAX_TEAM_NAME, OPERATOR } from "@/lib/users";
import { clientKey } from "@/lib/ratelimit";
import { logSafely, type LogEvent } from "@/lib/platformlog";
import {
  PLATFORM_COOKIE, PLATFORM_COOKIE_OPTIONS, PLATFORM_PATH, currentOperator, makePlatformToken, operatorConfig, signIn, signInLogEntry,
} from "@/lib/platform";
import { plans, MAX_NOTE } from "@/lib/plans";
import { accountFlags } from "@/lib/accountflags";
import { nextPlan, teamPlan, todayIn } from "@/lib/access";
import { invites } from "@/lib/invites";
import { siteUrl } from "@/lib/siteUrl";
import { clubList } from "@/lib/platformdata";
import { SPORTS } from "@/lib/sports";
import { getT } from "@/lib/i18n/server";
import { resendAiFailures } from "@/lib/billing";
import { clubs, normalDomain } from "@/lib/clubs";
import { decideRequest, sendVerification } from "@/lib/clubadmin";
import { clubMails } from "@/lib/mail";
import { shownAs } from "@/lib/clubLogin";

/** Every failed sign-in takes at least this long, whatever failed (rate limit included). */
const FAIL_MS = 1500;
const until = (t: number) => new Promise(r => setTimeout(r, Math.max(0, t - Date.now())));

export async function platformSignIn(_prev: string | null, form: FormData): Promise<string | null> {
  const started = Date.now();
  const t = await getT();
  const ip = await clientKey();
  const name = String(form.get("name") ?? "");
  const cfg = operatorConfig();
  const r = await signIn(
    { name, pass: String(form.get("pass") ?? ""), code: String(form.get("code") ?? ""), ip },
    await usersReady(), cfg,
  );
  // signed in first, logged after: a failing log write must not cost him the sign-in (or the used code)
  if (r.ok) (await cookies()).set(PLATFORM_COOKIE, makePlatformToken(r.name, r.version), PLATFORM_COOKIE_OPTIONS);
  await logSafely(signInLogEntry(r, name, ip, cfg)); // nothing for a refused (rate-limited) attempt
  if (!r.ok) { await until(started + FAIL_MS); return t.platform.failed; } // one message for every reason
  redirect(PLATFORM_PATH);
}

/* Sign-out ends every platform session (session_version bump), not only this browser's. */
export async function platformSignOut() {
  const op = await currentOperator();
  if (op) {
    await (await usersReady()).bump(op.name);
    await logSafely({ event: "sign-out", name: op.name, ipHash: await clientKey() });
  }
  (await cookies()).delete({ name: PLATFORM_COOKIE, path: PLATFORM_PATH });
  redirect(PLATFORM_PATH);
}

/** An operator action, logged under his name. */
async function log(op: { name: string }, event: LogEvent, detail: Record<string, unknown>) {
  await logSafely({ event, name: op.name, ipHash: await clientKey(), detail });
}

export async function markHandled(form: FormData) {
  const op = await currentOperator();
  if (!op) return;
  const id = String(form.get("id") ?? "");
  if (!id || id.length > 64) return;
  await leads().markHandled(id);
  await log(op, "lead-handled", { id });
  revalidatePath(PLATFORM_PATH);
}

/* AI meter events that failed twice (billing.ts): sent again, with the same identifiers. */
export async function resendAi(): Promise<string | null> {
  const op = await currentOperator();
  if (!op) return null;
  const r = await resendAiFailures();
  await log(op, "ai-resend", r);
  revalidatePath(PLATFORM_PATH);
  return (await getT()).platform.aiResent(r.sent, r.failed);
}

/* ---------- teams ---------- */

const text = (form: FormData, key: string) => String(form.get(key) ?? "").replace(/\s+/g, " ").trim();
const okName = (s: string) => !!s && s.length <= MAX_TEAM_NAME && !/[\u0000-\u001f\u007f]/.test(s);
const teamPage = (id: string) => `${PLATFORM_PATH}/lag/${encodeURIComponent(id)}`;

/* A club (an existing one, or a new one) and a team in it, on Gratis (no status row). Then
   to the team's page, where the first coach is invited. */
export async function createTeam(_prev: string | null, form: FormData): Promise<string | null> {
  const op = await currentOperator();
  if (!op) return null;
  const t = await getT();
  const name = text(form, "team"), clubPick = String(form.get("club") ?? ""), newClub = text(form, "clubName");
  const sport = String(form.get("sport") ?? "bandy");
  if (!okName(name)) return t.platform.needTeamName;
  if (!SPORTS[sport]) return t.platform.needTeamName;
  const u = await usersReady();
  let clubId: string;
  if (clubPick && clubPick !== "new") {
    if (!(await clubList()).some(c => c.id === clubPick)) return t.platform.needClub;
    clubId = clubPick;
  } else {
    if (!okName(newClub)) return t.platform.needClub;
    clubId = await u.createClub(newClub, "SE");
  }
  const team = await u.createTeam({ name, clubId, sport });
  await log(op, "team-created", { team: team.id, name, club: clubId });
  redirect(teamPage(team.id));
}

/* Set a team's status (the form's "do": extend, trial, gift, basic; access.ts nextPlan).
   Back to the team's page; a refused change says why there (?fel=<StatusProblem>). */
export async function changeStatus(form: FormData) {
  const op = await currentOperator();
  if (!op) return;
  const id = String(form.get("team") ?? "");
  if (!id || !(await (await usersReady()).team(id))) return;
  const action = String(form.get("do") ?? "");
  const r = nextPlan(action, await teamPlan(id), { days: Number(form.get("days")) || undefined, date: String(form.get("date") ?? "").trim() || null }, todayIn());
  if (!r.ok) redirect(`${teamPage(id)}?fel=${r.problem}`);
  await plans().set(id, r.plan, op.name, action);
  await log(op, "team-status", { team: id, do: action, ...r.plan });
  revalidatePath(teamPage(id));
  redirect(teamPage(id)); // clears an earlier ?fel
}

export async function addNote(form: FormData) {
  const op = await currentOperator();
  if (!op) return;
  const id = String(form.get("team") ?? "");
  const body = String(form.get("body") ?? "").trim().slice(0, MAX_NOTE);
  if (!id || !body || !(await (await usersReady()).team(id))) return;
  await plans().addNote(id, op.name, body);
  await log(op, "team-note", { team: id });
  revalidatePath(teamPage(id));
}

export type InviteResult = { url: string } | null;

/* A one-time link that makes a coach account in the team (the coaches' invite, invites.ts).
   Shown once. */
export async function createTeamInvite(_prev: InviteResult, form: FormData): Promise<InviteResult> {
  const op = await currentOperator();
  if (!op) return null;
  const id = String(form.get("team") ?? "");
  if (!id || !(await (await usersReady()).team(id))) return null;
  // the coaches see who invited: Lovtac, not the operator's account name
  const inv = await invites().create("lovtac", id);
  await log(op, "team-invite", { team: id, invite: inv.id });
  revalidatePath(teamPage(id));
  return { url: await siteUrl(`/inbjudan/${inv.token}`) };
}

/* ---------- clubs (#60) ---------- */

const CLUBS_PAGE = `${PLATFORM_PATH}/klubbar`;
const knownClub = async (id: string) => !!id && (await clubList()).some(c => c.id === id);

/* Approve or deny a request to become club admin ("do"): only one that is the operator's
   (the club has no admins, or they have had ADMIN_WINDOW_DAYS); the store adds the admin. */
export async function decideClubRequestOp(form: FormData) {
  const op = await currentOperator();
  if (!op) return;
  await decideRequest(String(form.get("id") ?? ""), form.get("do") === "approve", { kind: "operator", name: op.name }, clubMails(await getT()), await clientKey());
  revalidatePath(CLUBS_PAGE);
}

/* "Verify through the club's official address": a one-time link to the address typed. */
export async function sendClubVerification(_prev: string | null, form: FormData): Promise<string | null> {
  const op = await currentOperator();
  if (!op) return null;
  const t = await getT();
  const email = String(form.get("email") ?? "");
  const u = await usersReady();
  const r = await sendVerification(String(form.get("id") ?? ""), email, op.name, clubMails(t), await clientKey(), name => shownAs(u, name));
  revalidatePath(CLUBS_PAGE);
  return r === "ok" ? t.platform.verifySent(email.trim().toLowerCase()) : r === "invalid" ? t.platform.verifyBad : t.club.failed;
}

/* The club's official mail domain (empty: none), a signal for its requests. */
export async function setClubDomain(_prev: string | null, form: FormData): Promise<string | null> {
  const op = await currentOperator();
  if (!op) return null;
  const t = await getT();
  const club = String(form.get("club") ?? "");
  if (!(await knownClub(club))) return null;
  const raw = String(form.get("domain") ?? "").trim();
  const domain = raw ? normalDomain(raw) : null;
  if (raw && !domain) return t.platform.domainInvalid;
  await clubs().setDomain(club, domain);
  await log(op, "club-domain", { club, domain });
  revalidatePath(CLUBS_PAGE);
  return null;
}

/* Replace a club admin with another coach of the club, or remove one (never the last). */
export async function clubAdminOp(form: FormData) {
  const op = await currentOperator();
  if (!op) return;
  const club = String(form.get("club") ?? ""), name = String(form.get("name") ?? ""), next = String(form.get("next") ?? "");
  if (!(await knownClub(club)) || !name) return;
  if (form.get("do") === "replace") {
    if (next && (await clubs().replaceAdmin(club, name, next, op.name)) === "ok") await log(op, "club-admin-replaced", { club, account: name, to: next });
  } else if ((await clubs().removeAdmin(club, name)) === "ok") {
    await log(op, "club-admin-removed", { club, account: name });
  }
  revalidatePath(CLUBS_PAGE);
}

/* ---------- accounts ---------- */

/* Log out everywhere, lock or unlock an account ("do"). Never the operator. */
export async function accountAction(form: FormData) {
  const op = await currentOperator();
  if (!op) return;
  const name = String(form.get("name") ?? "");
  const what = String(form.get("do") ?? "");
  const u = await usersReady();
  const a = await u.account(name);
  if (!a || a.role === OPERATOR || name === op.name) return;
  let done = false;
  if (what === "logout") done = (await u.bump(name)) !== null;
  else if (what === "lock") done = await accountFlags().lock(name);
  else if (what === "unlock") done = await accountFlags().unlock(name);
  if (done) await log(op, what === "logout" ? "account-logout-all" : what === "lock" ? "account-lock" : "account-unlock", { account: name });
  revalidatePath(`${PLATFORM_PATH}/konton`);
}
