import { NextResponse } from "next/server";
import { readCapped } from "@/lib/body";
import { plans, STRIPE_ACTOR } from "@/lib/plans";
import { normalStatus, todayIn } from "@/lib/access";
import { logSafely } from "@/lib/platformlog";
import { usersReady } from "@/lib/users";
import { clubChange, clubRefs, clubSubscriptionNow, eventRefs, handled, parseEvent, stripeChange, stripeConfig, verifySignature, webhookSecret } from "@/lib/stripe";
import { clubs } from "@/lib/clubs";
import { clubList } from "@/lib/platformdata";

/* Stripe's webhook (no session: the proxy lets /api/stripe/ through). Nothing is read from the
   body before its signature (STRIPE_WEBHOOK_SECRET) checks out over the raw bytes. Each event
   id is handled once (plans.ts claimEvent, then finishEvent; a failure gives the claim back and
   answers 500, so Stripe retries; a claim neither finished nor given back, e.g. a killed
   function, is claimable again after CLAIM_STALE_S). The team: for a completed Checkout Session the team it was made for
   (client_reference_id, if that team exists); for anything else the team whose stored
   subscription or customer the event names, else metadata.team. Every applied event goes to
   the team's history and to platform_log as "stripe".
   A club's subscription (#60) is told apart first: the club whose stored subscription or
   customer the event names, else our metadata.club (for a completed Checkout Session that
   first). It gets the same claim, (created, id) order and price check (stripe.ts clubChange,
   clubs.ts applyStripe), and never touches a team's own plan. A completed club Checkout
   fetches its subscription, so its licences are stored with it. */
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
    const u = await usersReady();
    // a club's subscription (#60): its stored ids, else our metadata.club (a club that exists)
    const cr = clubRefs(e);
    const C = clubs();
    const namedClub = cr.club && (await clubList()).some(c => c.id === cr.club) ? cr.club : null;
    const storedClub = await C.clubOfStripe(cr);
    const club = e.type === "checkout.session.completed" ? namedClub ?? storedClub : storedClub ?? namedClub;
    if (club) {
      let change = clubChange(e, await C.billing(club), todayIn());
      // a completed Checkout names the subscription but not its items: ask Stripe, so the
      // licences are stored now (a failure answers 500 and Stripe retries)
      const cfg = stripeConfig();
      if (change && e.type === "checkout.session.completed" && change.subscription && cfg) {
        change = { ...change, ...(await clubSubscriptionNow(cfg, change.subscription)) };
      }
      const r = change ? await C.applyStripe(club, change) : { applied: false, dropped: [] as string[] };
      await P.finishEvent(e.id);
      await logSafely({
        event: "stripe", name: STRIPE_ACTOR, ipHash: null,
        detail: { club, type: e.type, id: e.id, ...(change?.plan ?? {}), ...(change?.qty ? { qty: change.qty } : {}), applied: r.applied, ...(r.dropped.length ? { dropped: r.dropped } : {}) },
      });
      return answer({ ok: true });
    }
    const refs = eventRefs(e);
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
