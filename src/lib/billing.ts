/* The AI coach's usage and what it costs (the AI coach itself is on its own branch; it calls
   reportAiUsage() once per proposal made). Usage is counted per team and calendar month
   (Stockholm) in table ai_usage; a team on Premium (tier "premium", access.ts) with a Stripe
   customer pays for every proposal beyond AI_QUOTA_INCLUDED a month: each one is sent to
   Stripe as a Billing Meter event (STRIPE_AI_METER_EVENT) and lands on the team's next
   invoice through the metered price on its subscription. Premium Obegränsad, Fri premium, a
   trial (no customer) and Gratis are never billed here. Without STRIPE_SECRET_KEY nothing is
   sent (usage is still counted).
   Neon when DATABASE_URL is set, otherwise .data/ai_usage.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { aiQuota, premiumOf, todayIn, DEFAULT_PLAN, STRIPE_STATUSES } from "./access";
import { plans } from "./plans";
import { meterEvent, stripeConfig } from "./stripe";

interface UsageStore {
  /** Add `n` to the team's count for `period` (YYYY-MM); the count after. */
  add(team: string, period: string, n: number): Promise<number>;
  get(team: string, period: string): Promise<number>;
}

// serialises init() across concurrent cold starts (users.ts 7_331_001-3, plans.ts 7_331_004, accountflags.ts 7_331_005)
const INIT_LOCK = 7_331_006;

const FILE = join(process.cwd(), ".data", "ai_usage.json");
const fileStore: UsageStore = {
  async add(team, period, n) {
    return locked(FILE, async () => {
      const d = await readJson<Record<string, number>>(FILE, {});
      const k = `${team}|${period}`;
      d[k] = (d[k] ?? 0) + n;
      await writeJson(FILE, d);
      return d[k];
    });
  },
  async get(team, period) { return (await readJson<Record<string, number>>(FILE, {}))[`${team}|${period}`] ?? 0; },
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
  ]).catch(e => { ready = null; throw e; }));
  return {
    async add(team, period, n) {
      await init();
      const rows = (await sql`INSERT INTO ai_usage (team_id, period, used) VALUES (${team}, ${period}, ${n})
        ON CONFLICT (team_id, period) DO UPDATE SET used = ai_usage.used + EXCLUDED.used, updated_at = now()
        RETURNING used`) as { used: number }[];
      return Number(rows[0].used);
    },
    async get(team, period) {
      await init();
      const rows = (await sql`SELECT used FROM ai_usage WHERE team_id = ${team} AND period = ${period}`) as { used: number }[];
      return Number(rows[0]?.used ?? 0);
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

/** Count `count` AI proposals for the team and bill those beyond Premium's monthly quota.
    Never throws for Stripe: a failed meter event is logged (usage stays counted). */
export async function reportAiUsage(team: string, count = 1, now: Date = new Date()): Promise<AiUsage> {
  if (!Number.isInteger(count) || count < 1 || count > 1000) throw new Error("reportAiUsage: count must be 1-1000");
  const period = usagePeriod(now);
  const used = await usage().add(team, period, count);
  const row = await plans().get(team);
  const p = premiumOf(row ?? DEFAULT_PLAN, todayIn(now));
  if (p.tier !== "premium") return { used, included: null, billed: 0 };
  const quota = aiQuota();
  const extra = beyondQuota(used, count, quota);
  const cfg = stripeConfig();
  const customer = row?.stripe.customer;
  // billed only on a running Stripe subscription (a trial has no customer, a gift is unlimited)
  if (!extra || !cfg || !customer || !STRIPE_STATUSES.includes(p.status)) return { used, included: quota, billed: 0 };
  try {
    // one identifier per step of the month's count: Stripe never counts the same step twice
    await meterEvent(cfg, { customer, value: extra, identifier: `ai:${team}:${period}:${used}` });
    return { used, included: quota, billed: extra };
  } catch (e) {
    console.error("reportAiUsage: meter event failed", team, period, used, e);
    return { used, included: quota, billed: 0 };
  }
}
