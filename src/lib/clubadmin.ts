/* Who is a club admin, and the request to become one (#60). The rules (the store: clubs.ts):
   - A club admin is a coach (users.role 'admin') in one of the club's teams with a
     club_admins row. The coaches' app works in his team (Me.team), so his club is that
     team's club: every club action checks it here (clubAdminOf), server-side. The operator
     never reaches the coaches' app (currentUser), and a team account is never an admin.
   - A request needs a confirmed e-mail address (the answer goes there), the coach's role in
     the club and a phone number (both for whoever decides), and is rate-limited.
     The club's admins decide it in the app; the operator when the club has none, or after
     ADMIN_WINDOW_DAYS. The operator can instead mail the club's official address a one-time
     link (VERIFY_DAYS, hashed, single use): its POST approves the request.
   - Mail: the operator on every new request (only if OPERATOR_EMAIL is set; else nothing),
     the club's admins (their confirmed addresses), and the applicant on the decision.
   - Everything is written to platform_log (club-*). */
import "server-only";
import { usersReady, normalEmail, type UserStore } from "./users";
import { clubs, isClubRole, normalPhone, requestRoute, MAX_REQUEST_NOTE, VERIFY_TOKEN_RE, type ClubRequest } from "./clubs";
import { clubList } from "./platformdata";
import { logSafely } from "./platformlog";
import { gate, quota, LIMITS } from "./ratelimit";
import type { Me } from "./auth";

/** Requests a coach may send per day. */
export const REQUESTS_PER_DAY = 3;

/** The mails of the request flow (mail.ts clubMails; tests record them). */
export type ClubMails = {
  /** A new request: the operator (OPERATOR_EMAIL) and the club's admins at `admins`. */
  request(r: ClubRequest, o: { shown: string; team: string; club: string; admins: string[] }): Promise<void>;
  /** The decision, to the applicant's address. */
  decision(r: ClubRequest, o: { club: string; to: string }): Promise<void>;
  /** The operator's verification link to the club's official address. */
  verify(to: string, token: string, o: { shown: string; club: string }): Promise<void>;
  /** A club admin made another coach admin: to that coach's confirmed address. */
  added(to: string, o: { club: string }): Promise<void>;
};

/** The club `team` belongs to, with its name. */
export async function clubOfTeam(team: string, u?: UserStore): Promise<{ id: string; name: string } | null> {
  const t = await (u ?? (await usersReady())).team(team);
  if (!t?.clubId) return null;
  const c = (await clubList()).find(x => x.id === t.clubId);
  return c ? { id: c.id, name: c.name } : null;
}

export type ClubAdminMe = { me: Me; club: string; clubName: string };

/** `me` as an admin of his team's club, or null: only a coach (role admin), and only for the
    club of the team he works in. */
export async function clubAdminOf(me: Me | null): Promise<ClubAdminMe | null> {
  if (!me || me.role !== "admin") return null;
  const c = await clubOfTeam(me.team);
  if (!c) return null;
  return (await clubs().isAdmin(c.id, me.name)) ? { me, club: c.id, clubName: c.name } : null;
}

/** The club's admins' confirmed addresses. */
async function adminAddresses(club: string, u: UserStore, but?: string) {
  const out: string[] = [];
  for (const a of await clubs().admins(club)) {
    if (a.name === but) continue;
    const e = await u.email(a.name);
    if (e?.confirmed) out.push(e.email);
  }
  return out;
}

export type RequestResult = "sent" | "pending" | "noEmail" | "noClub" | "already" | "tooMany" | "notCoach" | "badRole" | "badPhone";
/** What the form asks: the role in the club (CLUB_ROLES), a phone number and a message. */
export type RequestInput = { role: string; phone: string; note: string };

/** A coach asks to become admin of his team's club. */
export async function requestClubAdmin(me: Me, input: RequestInput, locale: string, mails: ClubMails, ipHash: string | null, shown: string): Promise<RequestResult> {
  if (me.role !== "admin") return "notCoach";
  const role = input.role, phone = normalPhone(input.phone);
  if (!isClubRole(role)) return "badRole";
  if (!phone) return "badPhone";
  const u = await usersReady();
  const c = await clubOfTeam(me.team, u);
  if (!c) return "noClub";
  const C = clubs();
  if (await C.isAdmin(c.id, me.name)) return "already";
  const email = await u.email(me.name);
  if (!email?.confirmed) return "noEmail";
  if ((await C.requests({ club: c.id, name: me.name, status: "pending" })).length) return "pending";
  if (!(await quota("club-request:" + me.name, REQUESTS_PER_DAY, 86400))) return "tooMany";
  const note = input.note.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, MAX_REQUEST_NOTE) || null;
  const made = await C.createRequest({ club: c.id, name: me.name, email: email.email, note, locale, role, phone });
  if (!made.ok) return "pending";
  const r = (await C.request(made.id))!;
  await logSafely({ event: "club-request", name: me.name, ipHash, detail: { club: c.id, request: made.id, account: me.name } });
  const team = (await u.teamName(me.team)) ?? "";
  await mails.request(r, { shown, team, club: c.name, admins: await adminAddresses(c.id, u, me.name) });
  return "sent";
}

/** A club admin makes another coach of the club admin too (no request needed: he vouches for
    him). Only a coach in one of the club's teams (the store checks); he is told by mail. */
export async function addClubAdmin(a: ClubAdminMe, name: string, mails: ClubMails, ipHash: string | null): Promise<boolean> {
  if (!name || name === a.me.name || !(await clubs().addAdmin(a.club, name, a.me.name))) return false;
  await logSafely({ event: "club-admin-added", name: a.me.name, ipHash, detail: { club: a.club, account: name } });
  const e = await (await usersReady()).email(name);
  if (e?.confirmed) await mails.added(e.email, { club: a.clubName });
  return true;
}

/** Approve or deny a request. `by`: a club admin of the request's club (any time), or the
    operator (only when the request is his: requestRoute). */
export async function decideRequest(id: string, approve: boolean, by: { kind: "admin"; who: ClubAdminMe } | { kind: "operator"; name: string }, mails: ClubMails, ipHash: string | null):
  Promise<"ok" | "missing" | "wait" | "forbidden"> {
  const C = clubs();
  const r = await C.request(id);
  if (!r || r.status !== "pending") return "missing";
  if (by.kind === "admin") {
    if (by.who.club !== r.club) return "forbidden";
  } else if (requestRoute(r, (await C.admins(r.club)).length > 0) !== "operator") {
    return "wait";
  }
  const name = by.kind === "admin" ? by.who.me.name : by.name;
  const done = await C.decide(id, approve ? "approved" : "denied", name, by.kind);
  if (!done) return "missing";
  await logSafely({ event: "club-decision", name, ipHash, detail: { club: r.club, request: id, account: r.name, status: done.status, how: by.kind } });
  await tellApplicant(done, mails);
  return "ok";
}

async function tellApplicant(r: ClubRequest, mails: ClubMails) {
  const u = await usersReady();
  const now = await u.email(r.name);
  const to = now?.confirmed ? now.email : r.email;
  const club = (await clubList()).find(c => c.id === r.club)?.name ?? "";
  await mails.decision(r, { club, to });
}

/** The operator mails the club's official address a one-time link that approves the
    request (only for a request that is his: requestRoute). */
export async function sendVerification(id: string, rawEmail: string, op: string, mails: ClubMails, ipHash: string | null, shown: (name: string) => Promise<string>):
  Promise<"ok" | "missing" | "wait" | "invalid"> {
  const email = normalEmail(rawEmail);
  if (!email) return "invalid";
  const C = clubs();
  const r = await C.request(id);
  if (!r || r.status !== "pending") return "missing";
  if (requestRoute(r, (await C.admins(r.club)).length > 0) !== "operator") return "wait";
  const token = await C.createVerification(id, email);
  const club = (await clubList()).find(c => c.id === r.club)?.name ?? "";
  await logSafely({ event: "club-verify-sent", name: op, ipHash, detail: { club: r.club, request: id, account: r.name, to: email } });
  await mails.verify(email, token, { shown: await shown(r.name), club });
  return "ok";
}

/** The verification link's page: whose request it is, while it is valid (opening it changes nothing). */
export async function verificationInfo(token: string): Promise<{ request: ClubRequest; email: string } | null> {
  if (!VERIFY_TOKEN_RE.test(token)) return null;
  const v = await clubs().verification(token);
  const r = v ? await clubs().request(v.requestId) : null;
  return v && r?.status === "pending" ? { request: r, email: v.email } : null;
}

/** The link's button was pressed (POST): the token is used (once) and the request approved. */
export async function confirmVerification(token: string, ip: string, mails: ClubMails): Promise<{ ok: true; request: ClubRequest } | { ok: false; limited?: boolean }> {
  if (!VERIFY_TOKEN_RE.test(token)) return { ok: false };
  const g = await gate([{ key: "club-verify:ip:" + ip, limit: LIMITS.name * 2 }]);
  if (g.wait) return { ok: false, limited: true };
  const v = await clubs().useVerification(token);
  if (!v) return { ok: false }; // gate() already counted it
  await g.passed([]);
  const done = await clubs().decide(v.requestId, "approved", "verify:" + v.email, "verify");
  if (!done) return { ok: false };
  await logSafely({ event: "club-verified", name: "verify", ipHash: ip, detail: { club: done.club, request: done.id, account: done.name, by: v.email } });
  await tellApplicant(done, mails);
  return { ok: true, request: done };
}
