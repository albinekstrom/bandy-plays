import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { foreignOrigin } from "@/lib/origin";
import { currentUser } from "@/lib/auth";
import { store } from "@/lib/store";
import { remotes, mayUseRemote, passWith, PASS_COOKIE, PASS_OPTIONS } from "@/lib/remote";
import { hasPremium } from "@/lib/access";

/* The presentation screen opens a remote-control session for a play (trainers of a team with
   Premium only). The screen gets the code's pass cookie, so its own polling is never counted
   as a guess. */
export async function POST(req: Request) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!mayUseRemote(me)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!(await hasPremium(me.team))) return NextResponse.json({ error: "premium" }, { status: 403 });
  const body = await req.json().catch(() => null);
  const playId = typeof body?.playId === "string" ? body.playId : "";
  if (!playId || !(await store(me.team).has(playId))) return NextResponse.json({ error: "not found" }, { status: 404 });
  const code = await remotes().create(playId);
  const jar = await cookies();
  jar.set(PASS_COOKIE, passWith(jar.get(PASS_COOKIE)?.value, me.name, code), PASS_OPTIONS);
  return NextResponse.json({ code }, { status: 201 });
}
