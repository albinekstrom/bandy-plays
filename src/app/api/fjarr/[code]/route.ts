import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { foreignOrigin } from "@/lib/origin";
import { currentUser, canSee } from "@/lib/auth";
import { remotes, CMDS, mayUseRemote, passHas, passWith, PASS_COOKIE, PASS_OPTIONS, type Remote } from "@/lib/remote";
import { gate, clientKey, LIMITS, STRICT } from "@/lib/ratelimit";
import { hasPremium } from "@/lib/access";

const unauthorized = () => NextResponse.json({ error: "unauthorized" }, { status: 401 });
const forbidden = () => NextResponse.json({ error: "forbidden" }, { status: 403 });
const notFound = () => NextResponse.json({ error: "not found" }, { status: 404 });
const bad = () => NextResponse.json({ error: "bad request" }, { status: 400 });
const valid = (code: string) => /^\d{4}$/.test(code);
/** wrong codes per account before the backoff starts (per IP: LIMITS.ip, short memory) */
const CODE_LIMIT = 10;

/** The remote for `code` if this trainer may use it: a remote for a play of his own team (a
    code of another team's is one that doesn't exist). A code he opened or already found (the
    pass cookie) costs nothing; any other lookup is counted first and given back when the
    code exists, so only wrong codes count (per IP and per account). The remote is Premium: a
    team without it gets 403 (also for a session opened before it lost Premium). */
async function find(code: string): Promise<Remote | NextResponse> {
  const me = await currentUser();
  if (!me) return unauthorized();
  if (!mayUseRemote(me)) return forbidden();
  if (!(await hasPremium(me.team))) return NextResponse.json({ error: "premium" }, { status: 403 });
  if (!valid(code)) return notFound();
  const jar = await cookies();
  const pass = jar.get(PASS_COOKIE)?.value;
  if (passHas(pass, me.name, code)) {
    const mine = await remotes().get(code);
    return mine && (await canSee(me, mine.playId)) ? mine : notFound();
  }
  const g = await gate([
    { key: "remote:ip:" + await clientKey(), limit: LIMITS.ip },
    { key: "remote:name:" + me.name, limit: CODE_LIMIT, ...STRICT },
  ]);
  if (g.wait) return NextResponse.json({ error: "too many", wait: g.wait }, { status: 429 });
  const remote = await remotes().get(code);
  if (!remote || !(await canSee(me, remote.playId))) return notFound(); // gate() already counted it
  await g.passed([]);
  jar.set(PASS_COOKIE, passWith(pass, me.name, code), PASS_OPTIONS);
  return remote;
}

/* Screen and phone both poll this: latest command (seq) and the screen's state. */
export async function GET(_req: Request, ctx: RouteContext<"/api/fjarr/[code]">) {
  const { code } = await ctx.params;
  const r = await find(code);
  if (r instanceof NextResponse) return r;
  return NextResponse.json(r, { headers: { "cache-control": "no-store" } });
}

/* The phone sends a command. */
export async function POST(req: Request, ctx: RouteContext<"/api/fjarr/[code]">) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const { code } = await ctx.params;
  const cmd = (await req.json().catch(() => null))?.cmd;
  if (typeof cmd !== "string" || !CMDS.test(cmd)) return bad();
  const r = await find(code);
  if (r instanceof NextResponse) return r;
  const seq = await remotes().command(code, cmd);
  return seq === null ? notFound() : NextResponse.json({ seq });
}

/* The screen reports what it shows. */
export async function PUT(req: Request, ctx: RouteContext<"/api/fjarr/[code]">) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const { code } = await ctx.params;
  const text = await req.text();
  if (text.length > 4000) return bad();
  let state: unknown;
  try { state = JSON.parse(text)?.state; } catch { return bad(); }
  const r = await find(code);
  if (r instanceof NextResponse) return r;
  return (await remotes().setState(code, state)) ? new NextResponse(null, { status: 204 }) : notFound();
}
