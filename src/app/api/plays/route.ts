import { NextResponse } from "next/server";
import { foreignOrigin } from "@/lib/origin";
import { currentUser, currentAdmin, visible } from "@/lib/auth";
import { store } from "@/lib/store";
import { newPlayData } from "@/lib/play";
import { DEFAULT_SPORT, knownSport, sportOf } from "@/lib/sports";
import { startOf } from "@/lib/lineup";
import { readLineup } from "@/lib/lineupStore";
import { dataOf, parsePlayData, upgrade } from "@/lib/schema";
import { getT } from "@/lib/i18n/server";
import { readCapped, jsonObject, MAX_PLAY_BYTES } from "@/lib/body";
import { checkMotion } from "@/lib/aiCoach/draft";

/* The plays of the user's team (on the team login: those shared with it). */
export async function GET() {
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await visible(me, await store(me.team).list()));
}

/* A new empty play in the trainer's team, with { copyOf: id } a copy of one of its plays
   (all its data and tags, but not its share link), or with { name, data } that play. */
export async function POST(req: Request) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const me = await currentAdmin();
  if (!me) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const plays = store(me.team);
  const t = await getT(); // names given at creation are stored text, in the creator's language
  const text = await readCapped(req, MAX_PLAY_BYTES);
  if (text === null) return NextResponse.json({ error: "too large", max: MAX_PLAY_BYTES }, { status: 413 });
  const body = text ? jsonObject(text) : null;
  if (body?.data !== undefined) {
    // { name, data }: a play the coach drew elsewhere (an AI proposal he accepted), checked like
    // a save and against the motion rules from step 1
    const data = parsePlayData(body.data);
    if (!data || !knownSport(data) || checkMotion(data.pieces, data.steps, sportOf(data)).length) return NextResponse.json({ error: "bad request" }, { status: 400 });
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
    const play = await plays.create(name || t.common.unnamedPlay, upgrade({ ...data, variants: data.variants ?? [] }));
    return NextResponse.json({ id: play.id }, { status: 201 });
  }
  const copyOf = typeof body?.copyOf === "string" ? body.copyOf : null;
  if (!copyOf) return NextResponse.json(await plays.create(t.common.newPlay, newPlayData(DEFAULT_SPORT, startOf(await readLineup(me.team)))), { status: 201 });
  const src = await plays.get(copyOf);
  if (!src) return NextResponse.json({ error: "not found" }, { status: 404 });
  const play = await plays.create(t.common.copyOf(src.name).slice(0, 80), dataOf({ ...src }), src.tags ?? []);
  return NextResponse.json({ id: play.id }, { status: 201 });
}
