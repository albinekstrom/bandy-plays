import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, COOKIE_OPTIONS, renewedToken, tokenOk } from "@/lib/session";

/* A quick first gate: only the cookie's signature and expiry, no database. Whether the
   session is still valid (version, account exists) is checked by currentUser() in every
   page, route handler and server action that touches data. */
export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  // the old super-admin page is gone (its content is on /platform)
  if (under(path, "/admin")) return new NextResponse("Not Found", { status: 404, headers: { "content-type": "text/plain" } });
  // /platform has its own cookie and sign-in (lib/platform.ts), checked by its page and server
  // actions: not the coaches' gate, and no cookie is ever renewed or set here
  if (under(path, "/platform")) return NextResponse.next();
  return keepSignedIn(req, await gate(req));
}

const under = (path: string, dir: string) => path === dir || path.startsWith(dir + "/");

/* Rolling sign-in: a valid coaches' session cookie older than a day is re-issued for another
   year on the way out. Only that cookie: the platform cookie is never renewed. */
async function keepSignedIn(req: NextRequest, res: NextResponse) {
  if (res.status !== 200) return res;
  const fresh = await renewedToken(req.cookies.get(COOKIE)?.value);
  if (fresh) res.cookies.set(COOKIE, fresh, COOKIE_OPTIONS);
  return res;
}

async function gate(req: NextRequest) {
  const path = req.nextUrl.pathname;
  // "/" exactly: the start page for a visitor, the playbook for a signed-in account. The
  // page decides with currentUser() and reads no team data for a visitor (app/page.tsx).
  if (path === "/") return NextResponse.next();
  // the open demo and everything under it (its sign-up form included) needs no login
  if (under(path, "/demo")) return NextResponse.next();
  // what Premium is: open to anyone; the page itself shows a coach his team's plan and buttons
  if (path === "/premium") return NextResponse.next();
  if (await tokenOk(req.cookies.get(COOKIE)?.value)) return NextResponse.next();
  if (path.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.redirect(new URL("/login", req.url));
}

/* Not run at all for: the login pages, the legal pages, token links, the version check,
   Stripe's webhook (signed, no session: app/api/stripe/webhook), Next's own files, the
   public files under /media (the ice texture, the start page's screenshot, the 3D view's
   player model), the app's icons and manifest, and for viewing without network the service
   worker (/sw.js) and the offline page (/offline: the same for everyone, reads nothing on
   the server; no session cookie is renewed on it, so the worker can keep it). */
export const config = {
  matcher: ["/((?!login|integritet|villkor|dela/|lag/|inbjudan/|api/version|api/stripe/|media/|_next/|favicon.ico|icon|apple-icon|manifest|sw\\.js|offline).*)"],
};
