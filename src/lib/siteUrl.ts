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

/** The team link, when the team login is open. */
export async function teamUrl(): Promise<string | null> {
  const { usersReady, TEAM_NAME } = await import("./users");
  const u = await usersReady();
  const token = await u.teamLink();
  if (!token || (await u.account(TEAM_NAME))?.role !== "team") return null;
  return siteUrl(`/lag/${token}`);
}
