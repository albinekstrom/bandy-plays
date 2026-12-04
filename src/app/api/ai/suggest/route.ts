import { NextResponse } from "next/server";
import { foreignOrigin } from "@/lib/origin";
import { canSee, currentUser } from "@/lib/auth";
import { locale } from "@/lib/i18n/server";
import { jsonObject, readCapped, MAX_PLAY_BYTES } from "@/lib/body";
import { realClient, type AiClient } from "@/lib/aiCoach/claude";
import { fakeClient } from "@/lib/aiCoach/fixture";
import { status, suggest } from "@/lib/aiCoach/handler";

/* The AI coach (src/lib/aiCoach): GET what the panel shows, POST a proposal. Trainers only;
   the team login and share links never get here (handler.ts). One call to Claude takes
   10-40 s: the SDK gives up at 55 s, under this limit. */
export const maxDuration = 60;

/** The SDK client; in local dev with AI_FAKE=1 a canned answer instead (never in a production build). */
function client(): AiClient | null {
  if (process.env.NODE_ENV !== "production" && process.env.AI_FAKE === "1") return fakeClient();
  return realClient();
}

export async function GET() {
  const r = await status(await currentUser(), { client: client() });
  return NextResponse.json(r.body, { status: r.status });
}

export async function POST(req: Request) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const text = await readCapped(req, MAX_PLAY_BYTES); // "next steps" sends the open play
  if (text === null) return NextResponse.json({ error: "tooLarge" }, { status: 413 });
  const r = await suggest(await currentUser(), jsonObject(text), { client: client(), locale: await locale(), canSee });
  return NextResponse.json(r.body, { status: r.status });
}
