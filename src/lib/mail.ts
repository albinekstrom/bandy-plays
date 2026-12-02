/* Outgoing mail (only the password reset link for now), through Resend's HTTP API with
   fetch: no SDK, server-side only, so the CSP is unaffected. Plain and short, no tracking.
   Env: RESEND_API_KEY; MAIL_FROM (default "Lovtac <no-reply@lovtac.se>"). Replies go to
   info@lovtac.se. Without a key the mail is not sent: in local dev the link is printed to
   the server console instead; in production only an error is logged (never the link). */
import "server-only";
import type { Dict } from "./i18n/sv";
import { RESET_MINUTES } from "./resets";

const API = "https://api.resend.com/emails";
const REPLY_TO = "info@lovtac.se";
export const DEFAULT_FROM = "Lovtac <no-reply@lovtac.se>";

export type Mail = { to: string; subject: string; text: string; html: string };

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The reset mail for account `name` (shown in capitals) with its link, in the language of `t`. */
export function resetMail(t: Pick<Dict, "mail" | "app">, to: string, name: string, link: string): Mail {
  const m = t.mail;
  const lines = [m.resetIntro(name.toUpperCase()), m.resetAction, link, m.resetExpiry(RESET_MINUTES), m.resetIgnore, `– ${t.app.name}`];
  const html = `<!DOCTYPE html><html><body style="font-family:sans-serif;line-height:1.5;color:#111">` +
    `<p>${esc(lines[0])}</p><p>${esc(lines[1])}<br><a href="${esc(link)}">${esc(link)}</a></p>` +
    `<p>${esc(lines[3])}</p><p>${esc(lines[4])}</p><p>${esc(lines[5])}</p></body></html>`;
  return { to, subject: m.resetSubject, text: lines.join("\n\n") + "\n", html };
}

/** Send `mail`; true if Resend took it. Never throws, and never logs the text (it holds the link). */
export async function sendMail(mail: Mail, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  const key = env.RESEND_API_KEY?.trim();
  if (!key) {
    if (env.NODE_ENV !== "production") console.info(`[mail] RESEND_API_KEY is not set; not sent to ${mail.to}:\n${mail.text}`);
    else console.error("[mail] RESEND_API_KEY is not set: a password reset mail was not sent");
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
