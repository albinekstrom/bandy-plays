/* The AI coach's server side, apart from the HTTP wrapper (src/app/api/ai/suggest), so the
   checks and the counting are tested with a stand-in client. Nothing here writes a play:
   the proposal goes back to the coach, who saves it through the normal paths if he wants it.

   Order: signed-in trainer of a team with the AI coach (aiTier) -> set up (API key) -> a
   valid request (for "next steps" a play he may see) -> fair use (per user, per team a day)
   -> the month's count (paid Premium: past the included ones only with the coach's yes,
   billing.ts) -> one call -> the draft made into play data and checked -> a delivered
   proposal counted and, beyond the quota, billed (reportAiUsage). Every call is logged with
   its tokens (ai_requests), never the prompt or the play. */
import "server-only";
import { randomUUID } from "node:crypto";
import type { Me } from "../auth";
import type { Locale } from "../i18n";
import type { Piece, Step } from "../types";
import { knownSport, sportById, sportOf } from "../sports";
import { parsePlayData } from "../schema";
import { quota } from "../ratelimit";
import { aiOveragePrice } from "../access";
import { aiBilledQuota, reportAiUsage, usagePeriod } from "../billing";
import { aiTier, dailyCeiling, type AiTier } from "./access";
import { aiRequests, type Outcome, type Tokens } from "./usage";
import { askForDraft, aiModel, unbilled, type AiClient } from "./claude";
import { draftToNewPlay, draftToNextSteps } from "./draft";
import { newPlayMessage, nextStepsMessage } from "./prompt";

export const MIN_TEXT = 3, MAX_TEXT = 600;
/** Fair use per user: this many proposals in USER_WINDOW seconds. */
export const USER_LIMIT = 10, USER_WINDOW = 10 * 60;
const DAY = 24 * 60 * 60;

export type Reply = { status: number; body: Record<string, unknown> };
const err = (status: number, error: string, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error, ...extra } });

export interface Deps {
  /** The SDK client, or null when no API key is set. */
  client: AiClient | null;
  locale: Locale;
  /** May this user see the play (auth.canSee)? */
  canSee: (me: Me, playId: string) => Promise<boolean>;
  now?: Date;
}

/** What the panel shows before asking: whether it works, and on paid Premium the month's count. */
export async function status(me: Me | null, deps: Pick<Deps, "client" | "now">): Promise<Reply> {
  if (!me) return err(401, "unauthorized");
  if (me.role !== "admin") return err(403, "forbidden");
  const tier = await aiTier(me.team, deps.now);
  if (!tier) return err(403, "notAllowed");
  return { status: 200, body: { ...(await counts(me.team, tier, deps.now)), configured: !!deps.client } };
}

/** The tier, and when proposals beyond the quota are billed: the month, its count, the quota and the price. */
async function counts(team: string, tier: AiTier, now?: Date) {
  const q = tier === "premium" ? await aiBilledQuota(team, now) : null;
  if (!q) return { tier };
  return { tier, month: usagePeriod(now), used: q.used, included: q.included, priceSek: aiOveragePrice() };
}

/** Ask for a proposal. body: { mode: "new" | "next", text, confirmExtra?, playId?, name?, pieces?, steps?, sport? }. */
export async function suggest(me: Me | null, body: Record<string, unknown> | null, deps: Deps): Promise<Reply> {
  if (!me) return err(401, "unauthorized");
  if (me.role !== "admin") return err(403, "forbidden"); // the team login, players: never
  const tier = await aiTier(me.team, deps.now);
  if (!tier) return err(403, "notAllowed");
  if (!deps.client) return err(503, "notSetUp");

  const mode = body?.mode;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if ((mode !== "new" && mode !== "next") || text.length < MIN_TEXT || text.length > MAX_TEXT) return err(400, "badRequest");

  // the open play as the editor shows it (its line being edited), checked like a save
  let open: { pieces: Piece[]; steps: Step[]; name: string; sport: ReturnType<typeof sportOf> } | null = null;
  if (mode === "next") {
    const playId = typeof body!.playId === "string" ? body!.playId : "";
    if (!playId || !(await deps.canSee(me, playId))) return err(404, "notFound");
    const parsed = parsePlayData({ pieces: body!.pieces, steps: body!.steps, ...(body!.sport !== undefined ? { sport: body!.sport } : {}) });
    if (!parsed || !knownSport(parsed)) return err(400, "badRequest");
    const name = typeof body!.name === "string" ? body!.name.slice(0, 80) : "";
    open = { pieces: parsed.pieces, steps: parsed.steps, name, sport: sportOf(parsed) };
  }
  const sport = open?.sport ?? sportById(undefined); // a new play is drawn for the default sport, as POST /api/plays

  // fair use, any tier: per user, then per team a day (both counted before the call)
  if (!(await quota(`ai:user:${me.name}`, USER_LIMIT, USER_WINDOW))) return err(429, "rateLimited");
  if (!(await quota(`ai:team:${me.team}`, dailyCeiling(), DAY))) {
    console.warn("[ai:ceiling] AI_DAILY_CEILING_REACHED", { team: me.team, ceiling: dailyCeiling() });
    return err(429, "dailyCeiling");
  }

  // the month's count (billing.ts): on paid Premium, past the quota only with the coach's yes
  const q = tier === "premium" ? await aiBilledQuota(me.team, deps.now) : null;
  const extra = !!q && q.used >= q.included;
  if (extra && body?.confirmExtra !== true) return err(402, "confirmExtra", { priceSek: aiOveragePrice(), included: q.included });

  const id = randomUUID();
  const model = aiModel();
  let tokens: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let outcome: Outcome = "error";
  let served = model;
  let reply: Reply;
  try {
    const user = open
      ? nextStepsMessage(text, deps.locale, open.pieces, open.steps, open.name)
      : newPlayMessage(text, deps.locale);
    const res = await askForDraft(deps.client, sport, user, { model });
    tokens = res.tokens;
    served = res.model;
    if (!res.ok) {
      outcome = res.outcome;
      reply = err(422, res.outcome);
    } else if (open) {
      const made = draftToNextSteps(open.pieces, open.steps, res.draft, sport);
      if (!made.ok) console.warn("[ai:draft] AI_DRAFT_REJECTED", { id, problems: made.problems });
      outcome = made.ok ? "ok" : "invalid";
      reply = made.ok ? { status: 200, body: { id, mode, base: made.value.base, steps: made.value.steps, repairs: made.repairs } } : err(422, "invalid");
    } else {
      const made = draftToNewPlay(res.draft, sport);
      if (!made.ok) console.warn("[ai:draft] AI_DRAFT_REJECTED", { id, problems: made.problems });
      outcome = made.ok ? "ok" : "invalid";
      const name = res.draft.title.trim().slice(0, 80) || text.slice(0, 60);
      reply = made.ok ? { status: 200, body: { id, mode, name, data: made.value, repairs: made.repairs } } : err(422, "invalid");
    }
  } catch (e) {
    // the SDK's error class only: messages can echo the request
    console.error("[ai:call] AI_CALL_FAILED", { id, errorClass: e instanceof Error ? e.constructor.name : "unknown", unbilled: unbilled(e) });
    reply = err(502, "failed");
  }

  // only a delivered proposal counts (and, beyond paid Premium's quota, is billed); a failed
  // count never takes back a proposal the call has already paid for
  let billed = 0;
  if (outcome === "ok") {
    try { billed = (await reportAiUsage(me.team, 1, deps.now)).billed; }
    catch (e) { console.error("[ai:usage] AI_USAGE_NOT_COUNTED", { id, team: me.team, errorClass: e instanceof Error ? e.constructor.name : "unknown" }); }
  }
  const beyond = outcome === "ok" && (extra || billed > 0);
  await aiRequests().log({ id, team: me.team, account: me.name, mode, model: served, tokens, outcome, extra: beyond });
  // usage only: no description, no play
  console.info("[ai:usage]", { id, team: me.team, mode, model: served, outcome, extra: beyond, ...tokens });
  return { status: reply.status, body: { ...reply.body, ...(await counts(me.team, tier, deps.now)) } };
}

/** The coach used proposal `id` (for measuring quality). */
export async function accepted(me: Me | null, id: unknown): Promise<Reply> {
  if (!me) return err(401, "unauthorized");
  if (me.role !== "admin") return err(403, "forbidden");
  if (typeof id !== "string" || !(await aiRequests().accept(me.team, id))) return err(404, "notFound");
  return { status: 200, body: { ok: true } };
}
