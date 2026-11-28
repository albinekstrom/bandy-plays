import { NextResponse } from "next/server";

/* True when the Origin header (scheme + host + port) is the origin this request was sent to.
   Missing Origin counts as fine; "null" or an unparsable one does not. */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (origin === null) return true;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!host) return false;
  const first = (v: string) => v.split(",")[0].trim();
  const proto = first(req.headers.get("x-forwarded-proto") ?? new URL(req.url).protocol.replace(":", ""));
  try {
    return new URL(origin).origin === new URL(`${proto}://${first(host)}`).origin;
  } catch {
    return false;
  }
}

/* CSRF guard for state-changing API routes: browsers always send Origin on
   POST/PUT/DELETE; if it names another origin than the one being asked, refuse.
   A missing Origin (curl, old tools) is let through: there is no browser
   session to ride on then, and the session cookie is still required.
   Server actions get the same check from Next.js itself (Origin vs Host). */
export function foreignOrigin(req: Request): NextResponse | null {
  return sameOrigin(req) ? null : NextResponse.json({ error: "forbidden" }, { status: 403 });
}
