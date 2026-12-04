/* The AI coach's usage and what it costs (the AI coach, src/lib/aiCoach, calls reportAiUsage()
   once per proposal delivered, and aiQuotaState() before one to ask the coach's yes). Usage
   is counted per team and calendar month (Stockholm) in table ai_usage: `used`, every
   proposal, and `premium_used`, those made while
   the team paid for Premium (tier "premium", access.ts, through Stripe). Only those count
   against AI_QUOTA_INCLUDED, so a team that moves to Premium mid-month still gets its quota.
   Each proposal beyond it is sent to Stripe as a Billing Meter event (STRIPE_AI_METER_EVENT)
   and lands on the team's next invoice through the metered price on its subscription.
   Premium Obegränsad, Fri premium, a trial (no customer) and Gratis are never billed here.
   A team with a club's Premium licence (#60) has the same quota per team; what goes beyond
   it is sent for the club's customer, so it lands on the club's invoice.
   Without STRIPE_SECRET_KEY nothing is sent (usage is still counted).
   A meter event that fails twice is kept in ai_meter_failures with its identifier (Stripe
   drops a second event with the same identifier, so resending is safe); the operator sees
   and resends them on /platform (resendAiFailures).
   Neon when DATABASE_URL is set, otherwise .data/ai_usage.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { aiQuota, premiumOf, todayIn, withClub, DEFAULT_PLAN, STRIPE_STATUSES } from "./access";
import { plans } from "./plans";
import { clubs } from "./clubs";
import { meterEvent, stripeConfig } from "./stripe";

/** A meter event Stripe didn't take: to be resent. */
export type MeterFailure = { id: string; team: string; customer: string; value: number; identifier: string; error: string; at: string };

interface UsageStore {
  /** Add `n` to the team's count for `period` (YYYY-MM), and to its Premium count if `premium`;
      both counts after. */
  add(team: string, period: string, n: number, premium: boolean): Promise<{ used: number; premiumUsed: number }>;
  get(team: string, period: string): Promise<number>;
  /** Both counts for `period`, as add() returns them. */
  counts(team: string, period: string): Promise<{ used: number; premiumUsed: number }>;
  addFailure(f: Omit<MeterFailure, "id" | "at">): Promise<void>;
  /** Not yet resent, oldest first. */
  failures(): Promise<MeterFailure[]>;
  markSent(id: string): Promise<void>;
}

// serialises init() across concurrent cold starts (users.ts 7_331_001-3, plans.ts 7_331_004, accountflags.ts 7_331_005)
const INIT_LOCK = 7_331_006;

type FileData = { usage: Record<string, number>; failures: (MeterFailure & { sentAt?: string })[] };
const FILE = join(process.cwd(), ".data", "ai_usage.json");
// the first version of the file was the usage map itself ("team|period" → count)
const readFile = async (): Promise<FileData> => {
  const d = await readJson<Record<string, unknown>>(FILE, {});
  if (d.usage && typeof d.usage === "object") return { usage: d.usage as Record<string, number>, failures: (d.failures as FileData["failures"]) ?? [] };
  return { usage: d as Record<string, number>, failures: [] };
};
const fileStore: UsageStore = {
  async add(team, period, n, premium) {
    return locked(FILE, async () => {
      const d = await readFile();
      const k = `${team}|${period}`, kp = `${k}|premium`;
      d.usage[k] = (d.usage[k] ?? 0) + n;
      if (premium) d.usage[kp] = (d.usage[kp] ?? 0) + n;
      await writeJson(FILE, d);
      return { used: d.usage[k], premiumUsed: d.usage[kp] ?? 0 };
    });
  },
  async get(team, period) { return (await readFile()).usage[`${team}|${period}`] ?? 0; },
  async counts(team, period) {
    const u = (await readFile()).usage, k = `${team}|${period}`;
    return { used: u[k] ?? 0, premiumUsed: u[`${k}|premium`] ?? 0 };
  },
  async addFailure(f) {
    await locked(FILE, async () => {
      const d = await readFile();
      if (!d.failures.some(x => x.identifier === f.identifier)) d.failures.push({ ...f, id: String(d.failures.length + 1), at: new Date().toISOString() });
      await writeJson(FILE, d);
    });
  },
  async failures() { return (await readFile()).failures.filter(f => !f.sentAt).map(({ sentAt: _s, ...f }) => { void _s; return f; }); },
  async markSent(id) {
    await locked(FILE, async () => {
      const d = await readFile();
      const f = d.failures.find(x => x.id === id);
      if (f) f.sentAt = new Date().toISOString();
      await writeJson(FILE, d);
    });
  },
};

function neonStore(url: string): UsageStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  const init = () => (ready ??= sql.transaction([
    sql`SELECT pg_advisory_xact_lock(${INIT_LOCK})`,
    sql`
      CREATE TABLE IF NOT EXISTS ai_usage (
        team_id text NOT NULL,
        period text NOT NULL,
        used integer NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (team_id, period)
      )`,
    sql`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS premium_used integer NOT NULL DEFAULT 0`,
    sql`
      CREATE TABLE IF NOT EXISTS ai_meter_failures (
        id bigserial PRIMARY KEY,
        team_id text NOT NULL,
        customer text NOT NULL,
        value integer NOT NULL,
        identifier text NOT NULL UNIQUE,
        error text NOT NULL,
        at timestamptz NOT NULL DEFAULT now(),
        sent_at timestamptz
      )`,
  ]).catch(e => { ready = null; throw e; }));
  return {
    async add(team, period, n, premium) {
      await init();
      const p = premium ? n : 0;
      const rows = (await sql`INSERT INTO ai_usage (team_id, period, used, premium_used) VALUES (${team}, ${period}, ${n}, ${p})
        ON CONFLICT (team_id, period) DO UPDATE SET used = ai_usage.used + EXCLUDED.used,
          premium_used = ai_usage.premium_used + EXCLUDED.premium_used, updated_at = now()
        RETURNING used, premium_used`) as { used: number; premium_used: number }[];
      return { used: Number(rows[0].used), premiumUsed: Number(rows[0].premium_used) };
    },
    async get(team, period) {
      await init();
      const rows = (await sql`SELECT used FROM ai_usage WHERE team_id = ${team} AND period = ${period}`) as { used: number }[];
      return Number(rows[0]?.used ?? 0);
    },
    async counts(team, period) {
      await init();
      const rows = (await sql`SELECT used, premium_used FROM ai_usage WHERE team_id = ${team} AND period = ${period}`) as { used: number; premium_used: number }[];
      return { used: Number(rows[0]?.used ?? 0), premiumUsed: Number(rows[0]?.premium_used ?? 0) };
    },
    async addFailure(f) {
      await init();
      await sql`INSERT INTO ai_meter_failures (team_id, customer, value, identifier, error) VALUES (${f.team}, ${f.customer}, ${f.value}, ${f.identifier}, ${f.error})
        ON CONFLICT (identifier) DO NOTHING`;
    },
    async failures() {
      await init();
      const rows = (await sql`SELECT id::text AS id, team_id, customer, value, identifier, error, at FROM ai_meter_failures
        WHERE sent_at IS NULL ORDER BY id`) as { id: string; team_id: string; customer: string; value: number; identifier: string; error: string; at: string | Date }[];
      return rows.map(r => ({ id: r.id, team: r.team_id, customer: r.customer, value: Number(r.value), identifier: r.identifier, error: r.error, at: new Date(r.at).toISOString() }));
    },
    async markSent(id) {
      await init();
      await sql`UPDATE ai_meter_failures SET sent_at = now() WHERE id = ${id}::bigint AND sent_at IS NULL`;
    },
  };
}

/** A new store (tests). */
export const usageStore = (url = process.env.DATABASE_URL): UsageStore => (url ? neonStore(url) : fileStore);
let chosen: UsageStore | null = null;
const usage = () => (chosen ??= usageStore());

/** The month usage is counted in: YYYY-MM in Stockholm. */
export const usagePeriod = (now: Date = new Date()) => todayIn(now).slice(0, 7);

/** Of `count` proposals that took the month's count to `used`, how many are beyond `quota`. */
export const beyondQuota = (used: number, count: number, quota: number) => Math.max(0, used - quota) - Math.max(0, used - count - quota);

/** The team's AI proposals this month. */
export async function aiUsage(team: string, now: Date = new Date()): Promise<number> {
  return usage().get(team, usagePeriod(now));
}

export type AiUsage = {
  /** The team's proposals this month, these included. */
  used: number;
  /** Proposals a month included in its tier (Premium), or null (no per-proposal charge). */
  included: number | null;
  /** How many of these were sent to Stripe to be billed. */
  billed: number;
};

/** The team's premium now, the Stripe customer that pays for it, and whether it pays for
    Premium through Stripe (a trial has no customer, a gift is unlimited): only then is a
    proposal beyond the quota billed. A club licence bills the club's customer (#60), and only
    counts while the club's billing runs (withClub). */
async function payerOf(team: string, now: Date) {
  const [row, lic] = await Promise.all([plans().get(team), clubs().licenceOf(team)]);
  const today = todayIn(now);
  const p = withClub(premiumOf(row ?? DEFAULT_PLAN, today), lic, today);
  const customer = (p.source === "club" ? lic?.billing?.customer : row?.stripe.customer) ?? null;
  const paying = p.premium && p.tier === "premium" && (p.source === "club" || STRIPE_STATUSES.includes(p.status)) && !!customer;
  return { p, customer, paying };
}

/** Where the team stands against Premium's monthly quota before its next proposal (the AI
    coach asks: for the coach's yes, or to stop). billed: paid Premium through Stripe; `used`
    is then the proposals made on it, and the next one past `included` is billed. Otherwise
    (a trial, Premium without a Stripe customer) nothing can be billed and `used` is every
    proposal this month. null without a quota (Obegränsad, Fri premium, Gratis). */
export async function aiQuotaState(team: string, now: Date = new Date()): Promise<{ used: number; included: number; billed: boolean } | null> {
  const { p, paying } = await payerOf(team, now);
  if (!p.premium || p.tier !== "premium") return null;
  const c = await usage().counts(team, usagePeriod(now));
  return { used: paying ? c.premiumUsed : c.used, included: aiQuota(), billed: paying };
}

const errorText = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 500);

/** Count `count` AI proposals for the team and bill those beyond Premium's monthly quota, but
    only when the coach said yes to the cost (`confirmed`, default true): a proposal that crossed
    the quota without it (two asked at once at the boundary) is counted, never billed.
    Never throws for Stripe: a meter event is tried twice, then kept for the operator to resend
    (usage stays counted). */
export async function reportAiUsage(team: string, count = 1, now: Date = new Date(), opts: { confirmed?: boolean } = {}): Promise<AiUsage> {
  if (!Number.isInteger(count) || count < 1 || count > 1000) throw new Error("reportAiUsage: count must be 1-1000");
  const period = usagePeriod(now);
  const { p, customer, paying } = await payerOf(team, now);
  const { used, premiumUsed } = await usage().add(team, period, count, paying);
  if (p.tier !== "premium" || !p.premium) return { used, included: null, billed: 0 };
  const quota = aiQuota();
  const extra = paying ? beyondQuota(premiumUsed, count, quota) : 0;
  if (extra && opts.confirmed === false) {
    console.warn("reportAiUsage: beyond the quota without the coach's yes, not billed", team, period, extra);
    return { used, included: quota, billed: 0 };
  }
  const cfg = stripeConfig();
  if (!extra || !cfg || !customer) return { used, included: quota, billed: 0 };
  // one identifier per step of the month's Premium count: Stripe never counts the same step twice
  const identifier = `ai:${team}:${period}:p${premiumUsed}`;
  let error: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await meterEvent(cfg, { customer, value: extra, identifier });
      return { used, included: quota, billed: extra };
    } catch (e) { error = e; }
  }
  console.error("reportAiUsage: meter event failed twice, kept for resending", team, identifier, error);
  await usage().addFailure({ team, customer, value: extra, identifier, error: errorText(error) })
    .catch(e => console.error("reportAiUsage: could not keep the failed meter event", identifier, extra, e));
  return { used, included: quota, billed: 0 };
}

/** Meter events that failed and haven't been resent (/platform). */
export const aiMeterFailures = () => usage().failures();

/** Resend every kept meter event (same identifier: Stripe counts each once); how many went
    through and how many still fail. */
export async function resendAiFailures(): Promise<{ sent: number; failed: number }> {
  const cfg = stripeConfig();
  const list = await usage().failures();
  if (!cfg) return { sent: 0, failed: list.length };
  let sent = 0, failed = 0;
  for (const f of list) {
    try {
      await meterEvent(cfg, { customer: f.customer, value: f.value, identifier: f.identifier });
      await usage().markSent(f.id);
      sent++;
    } catch (e) {
      console.error("resendAiFailures:", f.identifier, e);
      failed++;
    }
  }
  return { sent, failed };
}
