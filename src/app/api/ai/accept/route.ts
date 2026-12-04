import { NextResponse } from "next/server";
import { foreignOrigin } from "@/lib/origin";
import { currentUser } from "@/lib/auth";
import { accepted } from "@/lib/aiCoach/handler";

/* The coach used an AI proposal ({ id }): marked on its ai_requests row, to measure quality. */
export async function POST(req: Request) {
  const foreign = foreignOrigin(req);
  if (foreign) return foreign;
  const body = await req.json().catch(() => null);
  const r = await accepted(await currentUser(), body?.id);
  return NextResponse.json(r.body, { status: r.status });
}
