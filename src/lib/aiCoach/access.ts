/* Who gets the AI coach, and on which terms. It is a premium feature: aiTier is the only
   gate, and every route and page asks it, never a role or a team id of its own. The tier is
   the team's plan (premiumTier, src/lib/access.ts):
   - "premium" (Premium, and a trial): AI_QUOTA_INCLUDED proposals a month are included; on
     paid Premium each one after that is billed (billing.ts, reportAiUsage) once the coach has
     said yes to it.
   - "unlimited" (Premium Obegränsad, and the operator's Fri premium): no monthly count.
   - null (Gratis): no AI coach; the panel says it is part of Premium, with a link.
   Everyone also meets the fair-use guards (per user and per team per day, handler.ts). */
import { premiumTier } from "../access";

export type AiTier = "premium" | "unlimited";

const listed = (env: string | undefined, team: string) =>
  (env ?? "").split(",").map(s => s.trim()).filter(Boolean).includes(team);

/** The team's AI tier, or null when it has no AI coach. In local dev (never in a production
    build) the teams in env AI_COACH_TEAMS are "unlimited" whatever their plan. */
export async function aiTier(team: string, now: Date = new Date()): Promise<AiTier | null> {
  if (!team) return null;
  if (process.env.NODE_ENV !== "production" && listed(process.env.AI_COACH_TEAMS, team)) return "unlimited";
  const tier = await premiumTier(team, now);
  return tier === "premium_unlimited" ? "unlimited" : tier === "premium" ? "premium" : null;
}

const envInt = (v: string | undefined, def: number) => {
  const n = Number(v);
  return v !== undefined && v.trim() !== "" && Number.isInteger(n) && n >= 0 ? n : def;
};

/** Fair use: proposals a team may ask for in 24 hours, any tier (env AI_DAILY_CEILING, default 60). */
export const dailyCeiling = () => envInt(process.env.AI_DAILY_CEILING, 60);
