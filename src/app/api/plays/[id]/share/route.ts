import { NextResponse } from "next/server";
import { foreignOrigin } from "@/lib/origin";
import { randomBytes } from "node:crypto";
import { currentAdmin } from "@/lib/auth";
import { store } from "@/lib/store";
import { readOnlyTeam, readOnlyResponse } from "@/lib/access";

/* Turn a play's read-only share link on (POST) or off (DELETE). Only for a play of the
   trainer's own team. */
export async function POST(req: Request, ctx: RouteContext<"/api/plays/[id]/share">) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const me = await currentAdmin();
  if (!me) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (await readOnlyTeam(me.team)) return readOnlyResponse();
  const { id } = await ctx.params;
  const plays = store(me.team);
  const play = await plays.get(id);
  if (!play) return NextResponse.json({ error: "not found" }, { status: 404 });
  const token = play.shareToken || randomBytes(18).toString("base64url");
  if (!play.shareToken) await plays.share(id, token);
  return NextResponse.json({ token });
}

/* Revoking a link stays allowed for a read-only team (access.ts): it only takes access away. */
export async function DELETE(req: Request, ctx: RouteContext<"/api/plays/[id]/share">) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const me = await currentAdmin();
  if (!me) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  await store(me.team).share((await ctx.params).id, null);
  return new NextResponse(null, { status: 204 });
}
