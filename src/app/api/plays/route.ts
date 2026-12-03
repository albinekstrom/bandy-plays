import { NextResponse } from "next/server";
import { foreignOrigin } from "@/lib/origin";
import { currentUser, currentAdmin, visible } from "@/lib/auth";
import { store } from "@/lib/store";
import { newPlayData } from "@/lib/play";
import { DEFAULT_SPORT } from "@/lib/sports";
import { startOf } from "@/lib/lineup";
import { readLineup } from "@/lib/lineupStore";
import { dataOf } from "@/lib/schema";
import { getT } from "@/lib/i18n/server";
import { readOnlyTeam, readOnlyResponse } from "@/lib/access";

/* The plays of the user's team (on the team login: those shared with it). */
export async function GET() {
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await visible(me, await store(me.team).list()));
}

/* A new empty play in the trainer's team, or with { copyOf: id } a copy of one of its plays
   (all its data and tags, but not its share link). */
export async function POST(req: Request) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const me = await currentAdmin();
  if (!me) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (await readOnlyTeam(me.team)) return readOnlyResponse(); // no valid access: nothing new
  const plays = store(me.team);
  const t = await getT(); // names given at creation are stored text, in the creator's language
  const body = await req.json().catch(() => null);
  const copyOf = typeof body?.copyOf === "string" ? body.copyOf : null;
  if (!copyOf) return NextResponse.json(await plays.create(t.common.newPlay, newPlayData(DEFAULT_SPORT, startOf(await readLineup(me.team)))), { status: 201 });
  const src = await plays.get(copyOf);
  if (!src) return NextResponse.json({ error: "not found" }, { status: 404 });
  const play = await plays.create(t.common.copyOf(src.name).slice(0, 80), dataOf({ ...src }), src.tags ?? []);
  return NextResponse.json({ id: play.id }, { status: 201 });
}
