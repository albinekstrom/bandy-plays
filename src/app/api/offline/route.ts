import { NextResponse } from "next/server";
import { currentUser, visible } from "@/lib/auth";
import { store } from "@/lib/store";
import { usersReady } from "@/lib/users";
import { hasPremium } from "@/lib/access";
import { accountOf, type OfflineBatch } from "@/lib/offline/copies";
import type { Play } from "@/lib/types";

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/* The plays this account may see, whole, for keeping on the device (lib/offline): all of them,
   or with ?ids=a,b only those (a refresh of the copies kept). Never a share link. With them,
   whose they are and what the team's plan gives now (Premium), which the copies keep. Read only. */
export async function GET(req: Request) {
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const asked = new URL(req.url).searchParams.get("ids");
  const want = asked === null ? null : new Set(asked.split(",").filter(id => ID.test(id)).slice(0, 500));
  const plays = store(me.team);
  const ids = (await visible(me, await plays.list())).map(p => p.id).filter(id => !want || want.has(id));
  const [found, premium, club] = await Promise.all([
    Promise.all(ids.map(id => plays.get(id))),
    hasPremium(me.team),
    (async () => (await usersReady()).teamName(me.team))(),
  ]);
  const body: OfflineBatch = {
    account: accountOf(me),
    name: me.name,
    role: me.role,
    club: club ?? null,
    premium,
    plays: found.filter((p): p is Play => p !== null).map(p => ({ ...p, shareToken: null })),
  };
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}
