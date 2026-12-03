import { NextResponse } from "next/server";
import { foreignOrigin } from "@/lib/origin";
import { currentUser, canSee } from "@/lib/auth";
import { comments, view, MAX_AUTHOR, MAX_COMMENT } from "@/lib/comments";
import { gate, clientKey } from "@/lib/ratelimit";
import { getT } from "@/lib/i18n/server";
import { usersReady } from "@/lib/users";

/* The play's comments (GET) and a new one (POST). Everyone logged in reads and writes, on
   the plays of his own team (canSee); shared links (/dela) never reach this. */
const unauthorized = () => NextResponse.json({ error: "unauthorized" }, { status: 401 });
const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
// a burst guard per IP (a whole team may sit on one wifi): after this many in 15 min, a short wait
const COMMENT_LIMIT = 40;

export async function GET(_req: Request, ctx: RouteContext<"/api/plays/[id]/comments">) {
  const me = await currentUser();
  if (!me) return unauthorized();
  const { id } = await ctx.params;
  if (!(await canSee(me, id))) return NextResponse.json({ error: "not found" }, { status: 404 });
  const list = await comments().list(id);
  const t = await getT();
  // the team's trainers (admins) among the writers, for the "Tränare" tag
  const coaches = new Set((await (await usersReady()).members(me.team)).filter(u => u.role === "admin").map(u => u.name));
  return NextResponse.json(list.map(c => view(c, me, t.comments.teamAuthor, coaches)));
}

export async function POST(req: Request, ctx: RouteContext<"/api/plays/[id]/comments">) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const me = await currentUser();
  if (!me) return unauthorized();
  const { id } = await ctx.params;
  const b = await req.json().catch(() => null) as Record<string, unknown> | null;
  const body = typeof b?.body === "string" ? b.body.trim() : "";
  if (!body) return bad("empty");
  if (body.length > MAX_COMMENT) return bad("too long");
  // the team account is everyone, so the writer types a name; a personal account is its own name
  const typed = typeof b?.author === "string" ? b.author.trim().replace(/\s+/g, " ") : "";
  if (me.role === "team" && !typed) return bad("name");
  if (typed.length > MAX_AUTHOR) return bad("name");
  const author = me.role === "team" ? typed : me.name.toUpperCase();
  const step = Number.isInteger(b?.step) && (b!.step as number) >= 0 && (b!.step as number) < 1000 ? b!.step as number : null;
  const line = step !== null && typeof b?.line === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(b.line) ? b.line : null;
  // canSee: a play of his team (and, on the team login, shared with it)
  if (!(await canSee(me, id))) return NextResponse.json({ error: "not found" }, { status: 404 });
  const g = await gate([{ key: "comment:ip:" + await clientKey(), limit: COMMENT_LIMIT }]);
  if (g.wait) return NextResponse.json({ error: "too many", wait: g.wait }, { status: 429 });
  const made = await comments().add({ playId: id, step, line, author, account: me.name, body, byTeam: me.role === "team" });
  return NextResponse.json(view(made, me, (await getT()).comments.teamAuthor, new Set(me.role === "admin" ? [me.name] : [])), { status: 201 });
}
