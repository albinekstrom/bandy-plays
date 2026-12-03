import { NextResponse } from "next/server";
import { foreignOrigin } from "@/lib/origin";
import { currentAdmin } from "@/lib/auth";
import { store } from "@/lib/store";
import { cleanTags, MAX_TAGS, MAX_TAG_LEN } from "@/lib/tags";
import { readOnlyTeam, readOnlyResponse } from "@/lib/access";

export async function PUT(req: Request, ctx: RouteContext<"/api/plays/[id]/tags">) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const me = await currentAdmin();
  if (!me) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (await readOnlyTeam(me.team)) return readOnlyResponse();
  const body = await req.json().catch(() => null);
  const raw = body?.tags;
  if (!Array.isArray(raw) || raw.length > MAX_TAGS || !raw.every(t => typeof t === "string" && t.trim().length <= MAX_TAG_LEN)) {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const tags = cleanTags(raw);
  const ok = await store(me.team).setTags((await ctx.params).id, tags);
  return ok ? NextResponse.json({ tags }) : NextResponse.json({ error: "not found" }, { status: 404 });
}
