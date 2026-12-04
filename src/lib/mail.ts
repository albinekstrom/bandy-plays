/* Outgoing mail (password reset, address confirmation, address-change notice), through
   Resend's HTTP API with fetch: no SDK, server-side only, so the CSP is unaffected. Plain
   and short, no tracking. Links in mail use a fixed origin (mailUrl, never the request's
   Host). Env: RESEND_API_KEY; MAIL_FROM (default "Lovtac <no-reply@lovtac.se>"). Replies
   go to info@lovtac.se. Without a key the mail is not sent: in local dev the text (with its
   link) is printed to the server console; in production only an error is logged. */
import "server-only";
import { after } from "next/server";
import type { Dict } from "./i18n/sv";
import { RESET_MINUTES } from "./resets";
import { CONFIRM_HOURS, type EmailMails } from "./emails";
import { mailUrl } from "./siteUrl";
import { usersReady, normalEmail } from "./users";
import { shownAs } from "./clubLogin";
import { VERIFY_DAYS, type ClubRole } from "./clubs";
import type { ClubMails } from "./clubadmin";
import { dictOf, isLocale } from "./i18n";

const API = "https://api.resend.com/emails";
const REPLY_TO = "info@lovtac.se";
export const DEFAULT_FROM = "Lovtac <no-reply@lovtac.se>";

export type Mail = { to: string; subject: string; text: string; html: string };
type T = Pick<Dict, "mail" | "app" | "club">;

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Paragraphs, and optionally a link after the first `before` of them. */
function compose(t: T, to: string, subject: string, paras: string[], link?: { url: string; before: number }): Mail {
  const all = [...paras, `– ${t.app.name}`];
  const text = link ? [...all.slice(0, link.before), link.url, ...all.slice(link.before)] : all;
  const html = `<!DOCTYPE html><html><body style="font-family:sans-serif;line-height:1.5;color:#111">` +
    all.map((p, i) => `<p>${esc(p)}${link && i === link.before - 1 ? `<br><a href="${esc(link.url)}">${esc(link.url)}</a>` : ""}</p>`).join("") +
    `</body></html>`;
  return { to, subject, text: text.join("\n\n") + "\n", html };
}

/** The reset mail for the account shown as `name` (its display name) with its link, in the language of `t`. */
export function resetMail(t: T, to: string, name: string, link: string): Mail {
  const m = t.mail;
  return compose(t, to, m.resetSubject, [m.resetIntro(name), m.resetAction, m.resetExpiry(RESET_MINUTES), m.resetIgnore], { url: link, before: 2 });
}

/** The confirmation link for a new address of the account shown as `name`. */
export function confirmMail(t: T, to: string, name: string, link: string): Mail {
  const m = t.mail;
  return compose(t, to, m.confirmSubject, [m.confirmIntro(name), m.confirmAction, m.confirmExpiry(CONFIRM_HOURS), m.confirmIgnore], { url: link, before: 2 });
}

/** To a confirmed address that is being replaced or removed. No link. */
export function noticeMail(t: T, to: string, name: string): Mail {
  const m = t.mail;
  return compose(t, to, m.noticeSubject, [m.noticeBody(name), m.noticeIgnore]);
}

/** Send `mail`; true if Resend took it. Never throws. Production never logs the text (it may hold a link). */
export async function sendMail(mail: Mail, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  const key = env.RESEND_API_KEY?.trim();
  if (!key) {
    if (env.NODE_ENV !== "production") console.info(`[mail] RESEND_API_KEY is not set; not sent to ${mail.to}:\n${mail.text}`);
    else console.error("[mail] RESEND_API_KEY is not set: a mail was not sent");
    return false;
  }
  try {
    const r = await fetch(API, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.MAIL_FROM?.trim() || DEFAULT_FROM, to: [mail.to], reply_to: REPLY_TO, subject: mail.subject, text: mail.text, html: mail.html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) console.error(`[mail] Resend answered ${r.status}: ${(await r.text().catch(() => "")).slice(0, 300)}`);
    return r.ok;
  } catch (e) {
    console.error("[mail] sending failed:", (e as Error).message);
    return false;
  }
}

/** Run `work` after the response (server actions only); errors are logged, never shown. */
export function later(what: string, work: () => Promise<unknown>) {
  after(async () => {
    try { await work(); } catch (e) { console.error(`[mail] ${what} failed:`, (e as Error).message); }
  });
}

/** An absolute link for a mail, or null (logged) when SITE_URL is not a usable origin. */
async function linkTo(path: string) {
  const url = await mailUrl(path);
  if (!url) console.error("[mail] SITE_URL is not an http(s) origin: no link sent");
  return url;
}

/** Send the reset mail with the link for `token` (call inside later()). */
export async function deliverReset(t: T, to: { name: string; email: string }, token: string) {
  const url = await linkTo(`/login/aterstall/${token}`);
  if (url) await sendMail(resetMail(t, to.email, await shownAs(await usersReady(), to.name), url));
}

/** A new club admin request, to the operator (in Swedish) or a club admin (in `t`): who, his
    role in the club and phone, then the link. */
export function clubRequestMail(t: T, to: string, o: { shown: string; team: string; club: string; role: ClubRole | null; phone: string | null }, link: string, operator: boolean): Mail {
  const m = t.mail;
  const who = [m.clubRequestBody(o.shown, o.team, o.club), ...(o.role ? [m.clubRequestRole(t.club.roles[o.role], o.phone ?? "")] : [])];
  return compose(t, to, m.clubRequestSubject(o.club), [...who, operator ? m.clubRequestOperator : m.clubRequestAdmins], { url: link, before: who.length + 1 });
}
/** The decision on a club admin request, to the applicant. */
export function clubDecisionMail(t: T, to: string, club: string, approved: boolean, link: string): Mail {
  const m = t.mail;
  return approved
    ? compose(t, to, m.clubDecisionSubject(club), [m.clubApproved(club)], { url: link, before: 1 })
    : compose(t, to, m.clubDecisionSubject(club), [m.clubDenied(club), m.clubDeniedHelp]);
}
/** The operator's verification link to the club's official address. */
export function clubVerifyMail(t: T, to: string, o: { shown: string; club: string }, link: string): Mail {
  const m = t.mail;
  return compose(t, to, m.clubVerifySubject(o.club), [m.clubVerifyIntro(o.shown, o.club), m.clubVerifyAction, m.clubVerifyExpiry(VERIFY_DAYS), m.clubVerifyIgnore], { url: link, before: 2 });
}

/** The operator's own address for notices (env OPERATOR_EMAIL), or null: then none is sent. */
export const operatorEmail = (env: Record<string, string | undefined> = process.env) => normalEmail(env.OPERATOR_EMAIL ?? "");

/** The mails of the club admin request flow (clubadmin.ts), each sent after the response.
    `t`: the language of whoever acts; the operator's notice is Swedish, the decision is in
    the language the applicant asked in. */
export function clubMails(t: T): ClubMails {
  return {
    async request(r, o) {
      later("club request", async () => {
        const op = operatorEmail();
        const toOp = await linkTo("/platform/klubbar");
        const who = { ...o, role: r.role, phone: r.phone };
        if (op && toOp) await sendMail(clubRequestMail(dictOf("sv"), op, who, toOp, true));
        const toClub = await linkTo("/klubb");
        if (toClub) for (const a of o.admins) await sendMail(clubRequestMail(t, a, who, toClub, false));
      });
    },
    async decision(r, o) {
      later("club decision", async () => {
        const url = await linkTo("/klubb");
        if (url) await sendMail(clubDecisionMail(dictOf(isLocale(r.locale) ? r.locale : "sv"), o.to, o.club, r.status === "approved", url));
      });
    },
    async verify(to, token, o) {
      later("club verification", async () => {
        const url = await linkTo(`/login/klubb/${token}`);
        if (url) await sendMail(clubVerifyMail(t, to, o, url));
      });
    },
    async added(to, o) {
      later("club admin added", async () => {
        const url = await linkTo("/klubb");
        if (url) await sendMail(clubDecisionMail(t, to, o.club, true, url));
      });
    },
  };
}

/** The mails of an address change (emails.ts), each sent after the response. */
export function emailMails(t: T): EmailMails {
  return {
    async confirm(to, name, token) {
      later("confirmation", async () => {
        const url = await linkTo(`/login/bekrafta/${token}`);
        if (url) await sendMail(confirmMail(t, to, await shownAs(await usersReady(), name), url));
      });
    },
    async notice(to, name) { later("notice", async () => sendMail(noticeMail(t, to, await shownAs(await usersReady(), name)))); },
  };
}
