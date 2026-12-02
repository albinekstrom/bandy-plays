import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, tokenOk } from "@/lib/session";

/* A quick first gate: only the cookie's signature and expiry, no database. Whether the
   session is still valid (version, account exists) is checked by currentUser() in every
   page, route handler and server action that touches data. */
export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  // "/" exactly: the start page for a visitor, the playbook for a signed-in account. The
  // page decides with currentUser() and reads no team data for a visitor (app/page.tsx).
  if (path === "/") return NextResponse.next();
  // the open demo and everything under it (its sign-up form included) needs no login
  if (path === "/demo" || path.startsWith("/demo/")) return NextResponse.next();
  if (await tokenOk(req.cookies.get(COOKIE)?.value)) return NextResponse.next();
  if (path.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.redirect(new URL("/login", req.url));
}

/* Not run at all for: the login pages, the legal pages, token links, the version check,
   Next's own files and the public pictures under /media (the ice texture and the start
   page's screenshot). */
export const config = {
  matcher: ["/((?!login|integritet|villkor|dela/|lag/|inbjudan/|api/version|media/|_next/|favicon.ico|icon|apple-icon|manifest).*)"],
};
