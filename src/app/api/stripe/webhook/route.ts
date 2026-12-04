import { NextResponse } from "next/server";
import { readCapped } from "@/lib/body";
import { plans, STRIPE_ACTOR } from "@/lib/plans";
import { normalStatus, todayIn } from "@/lib/access";
import { logSafely } from "@/lib/platformlog";
import { usersReady } from "@/lib/users";
import { eventRefs, handled, parseEvent, stripeChange, verifySignature, webhookSecret } from "@/lib/stripe";

/* Stripe's webhook (no session: the proxy lets /api/stripe/ through). Nothing is read from the
   body before its signature (STRIPE_WEBHOOK_SECRET) checks out over the raw bytes. Each event
   id is handled once (plans.ts claimEvent, then finishEvent; a failure gives the claim back and
   answers 500, so Stripe retries; a claim neither finished nor given back, e.g. a killed
   function, is claimable again after CLAIM_STALE_S). The team: for a completed Checkout Session the team it was made for
   (client_reference_id, if that team exists); for anything else the team whose stored
   subscription or customer the event names, else metadata.team. Every applied event goes to
   the team's history and to platform_log as "stripe". */
const MAX_BYTES = 512 * 1024;
const answer = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status });

export async function POST(req: Request) {
  const secret = webhookSecret();
  if (!secret) return answer({ error: "not configured" }, 503);
  const raw = await readCapped(req, MAX_BYTES);
  if (raw === null) return answer({ error: "too large" }, 413);
  if (!verifySignature(raw, req.headers.get("stripe-signature"), secret)) return answer({ error: "bad signature" }, 400);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return answer({ error: "bad request" }, 400); }
  const e = parseEvent(parsed);
  if (!e) return answer({ error: "bad request" }, 400);
  if (!handled(e.type)) return answer({ ignored: true });

  const P = plans();
  if (!(await P.claimEvent(e.id, e.type))) return answer({ duplicate: true });
  try {
    const refs = eventRefs(e);
    const u = await usersReady();
    const named = refs.team && (await u.team(refs.team)) ? refs.team : null;
    const stored = await P.teamOfStripe(refs);
    // our own Checkout Session says which team paid; later events go by the stored ids
    const team = e.type === "checkout.session.completed" ? named ?? stored : stored ?? named;
    if (!team) {
      await logSafely({ event: "stripe", name: STRIPE_ACTOR, ipHash: null, detail: { type: e.type, id: e.id, team: null } });
      await P.finishEvent(e.id);
      return answer({ ignored: "no team" });
    }
    const row = await P.get(team);
    const plan = row ? { status: normalStatus(row.status), ends: row.ends } : { status: "basic" as const, ends: null };
    const change = stripeChange(e, plan, row?.stripe ?? { customer: null, subscription: null, eventAt: null }, todayIn());
    const applied = change ? await P.applyStripe(team, change) : false;
    await P.finishEvent(e.id);
    await logSafely({
      event: "stripe", name: STRIPE_ACTOR, ipHash: null,
      detail: { team, type: e.type, id: e.id, ...(change?.plan ?? {}), ...(change?.tier ? { tier: change.tier } : {}), applied },
    });
    return answer({ ok: true });
  } catch (err) {
    console.error("stripe webhook:", e.type, e.id, err);
    // if this fails too, the claim stays unfinished: Stripe's retry takes it after CLAIM_STALE_S
    await P.releaseEvent(e.id).catch(r => console.error("stripe webhook: release failed", e.id, r));
    return answer({ error: "failed" }, 500);
  }
}
