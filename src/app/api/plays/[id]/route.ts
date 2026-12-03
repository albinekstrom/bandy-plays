import { NextResponse } from "next/server";
import { foreignOrigin } from "@/lib/origin";
import { currentUser, currentAdmin, canSee, forViewer } from "@/lib/auth";
import { store } from "@/lib/store";
import { comments } from "@/lib/comments";
import { dataOf, parsePlayData, upgrade } from "@/lib/schema";
import { getT } from "@/lib/i18n/server";
import { readCapped, jsonObject, MAX_PLAY_BYTES } from "@/lib/body";
import { readOnlyTeam, readOnlyResponse } from "@/lib/access";

const unauthorized = () => NextResponse.json({ error: "unauthorized" }, { status: 401 });
const forbidden = () => NextResponse.json({ error: "forbidden" }, { status: 403 });

export async function GET(_req: Request, ctx: RouteContext<"/api/plays/[id]">) {
  const me = await currentUser();
  if (!me) return unauthorized();
  const { id } = await ctx.params;
  // another team's play, or (for the team login) one not shared with it, is one that isn't there
  const play = (await canSee(me, id)) ? await store(me.team).get(id) : null;
  return play ? NextResponse.json(forViewer(play, me)) : NextResponse.json({ error: "not found" }, { status: 404 });
}

/** Request id for correlating log lines: Vercel's if present, else a random one. */
const requestId = (req: Request) => req.headers.get("x-vercel-id") ?? crypto.randomUUID();

export async function PUT(req: Request, ctx: RouteContext<"/api/plays/[id]">) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const me = await currentAdmin();
  if (!me) return forbidden();
  // no valid access: refused before anything is read; the editor keeps the coach's changes and says why
  if (await readOnlyTeam(me.team)) return readOnlyResponse();
  // the size first: unknown fields are kept, so without a cap any amount would be stored
  const text = await readCapped(req, MAX_PLAY_BYTES);
  if (text === null) return NextResponse.json({ error: "too large", max: MAX_PLAY_BYTES }, { status: 413 });
  const body = jsonObject(text);
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 80) || (await getT()).common.unnamedPlay : null;
  // everything but the name and request fields is play data, fields this version doesn't know included
  const parsed = body && parsePlayData(dataOf(body));
  const { id } = await ctx.params;
  if (!name || !parsed) {
    console.error("[plays:save] PLAY_SAVE_REJECTED", { id, requestId: requestId(req) }); // never log the body: it is play content
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  // rev: the revision the editor built on. Tabs from before revisions don't send it and simply save.
  // The team is the trainer's: a play of another team is not found (a tab from before teams sends none).
  const rev = Number.isInteger(body.rev) ? (body.rev as number) : undefined;
  let play;
  try {
    play = await store(me.team).update(id, name, upgrade({ ...parsed, variants: parsed.variants ?? [] }), rev);
  } catch (err) {
    // stable code and error class only: raw driver messages can contain data
    console.error("[plays:save] PLAY_SAVE_FAILED", { id, requestId: requestId(req), errorClass: err instanceof Error ? err.constructor.name : "unknown" });
    return NextResponse.json({ error: "save failed" }, { status: 500 });
  }
  if (play === "conflict") {
    // a warning, not an error: with two tabs open a 409 is normal now and then
    console.warn("[plays:conflict] PLAY_SAVE_CONFLICT", { id, requestId: requestId(req), rev });
    return NextResponse.json({ error: "conflict" }, { status: 409 });
  }
  return play ? NextResponse.json({ updatedAt: play.updatedAt, revision: play.revision ?? 0 }) : NextResponse.json({ error: "not found" }, { status: 404 });
}

export async function DELETE(req: Request, ctx: RouteContext<"/api/plays/[id]">) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const me = await currentAdmin();
  if (!me) return forbidden();
  if (await readOnlyTeam(me.team)) return readOnlyResponse(); // never delete without valid access
  const { id } = await ctx.params;
  // the comments go only with a play this team really had
  if (await store(me.team).remove(id)) await comments().removeForPlay(id);
  return new NextResponse(null, { status: 204 });
}
