import "server-only";
import { headers } from "next/headers";

/** An absolute link on this site (for links people send on: team link, invites). */
export async function siteUrl(path: string) {
  const h = await headers();
  const first = (v: string) => v.split(",")[0].trim();
  const host = first(h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000");
  const proto = first(h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https"));
  return `${proto}://${host}${path}`;
}

export const PRODUCTION_ORIGIN = "https://lovtac.se";

/** The origin for links sent by mail, never taken from the request in a deployed build
    (Host / X-Forwarded-Host can be forged, and a reset link must not point elsewhere):
    env SITE_URL, else https://lovtac.se in production; the request's origin only in
    `next dev`. null: SITE_URL is set but not an http(s) origin (then nothing is sent). */
export function fixedOrigin(env: Record<string, string | undefined> = process.env): string | null {
  const set = env.SITE_URL?.trim();
  if (set) {
    try {
      const u = new URL(set);
      return (u.protocol === "https:" || u.protocol === "http:") ? u.origin : null;
    } catch { return null; }
  }
  return env.NODE_ENV === "development" ? "" : PRODUCTION_ORIGIN;
}

/** An absolute link for a mail (reset, address confirmation). See fixedOrigin(). */
export async function mailUrl(path: string): Promise<string | null> {
  const origin = fixedOrigin();
  if (origin === "") return siteUrl(path); // next dev only
  return origin == null ? null : origin + path;
}

/** The team link, when the team login is open. */
export async function teamUrl(): Promise<string | null> {
  const { usersReady, TEAM_NAME } = await import("./users");
  const u = await usersReady();
  const token = await u.teamLink();
  if (!token || (await u.account(TEAM_NAME))?.role !== "team") return null;
  return siteUrl(`/lag/${token}`);
}
