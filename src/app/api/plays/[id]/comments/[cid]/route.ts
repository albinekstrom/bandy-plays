import { NextResponse } from "next/server";
import { foreignOrigin } from "@/lib/origin";
import { currentUser, canSee } from "@/lib/auth";
import { comments, canRemove } from "@/lib/comments";

/* Remove a comment: an admin any, a personal account its own (see canRemove). */
export async function DELETE(req: Request, ctx: RouteContext<"/api/plays/[id]/comments/[cid]">) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, cid } = await ctx.params;
  const c = await comments().get(cid);
  if (!c || c.playId !== id || !(await canSee(me, id))) return new NextResponse(null, { status: 204 });
  if (!canRemove(c, me)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  await comments().remove(cid);
  return new NextResponse(null, { status: 204 });
}
