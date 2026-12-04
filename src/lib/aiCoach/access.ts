/* Who gets the AI coach, and on which terms. It is a premium feature: aiTier is the only
   gate, and every route, page and component asks it (through aiAllowed or the tier), never a
   role or a team id of its own.
   - "premium": AI_QUOTA_INCLUDED proposals a month are included; each one after that is
     billed on the team's invoice (onExtraProposal) once the coach has said yes to it.
   - "unlimited": no monthly count (premium_unlimited, and premium the operator gives away).
   Everyone also meets the fair-use guards (per user and per team per day, handler.ts). */
import { FIRST_TEAM } from "../teams";

export type AiTier = "premium" | "unlimited";

const listed = (env: string | undefined, team: string) =>
  (env ?? "").split(",").map(s => s.trim()).filter(Boolean).includes(team);

/** The team's AI tier, or null when it has no AI coach. For now: the first team and the
    teams in env AI_COACH_TEAMS are "unlimited", the teams in AI_COACH_PREMIUM_TEAMS "premium". */
export async function aiTier(team: string): Promise<AiTier | null> {
  // TODO(#52): use premiumTier(team)
  if (!team) return null;
  if (team === FIRST_TEAM || listed(process.env.AI_COACH_TEAMS, team)) return "unlimited";
  if (listed(process.env.AI_COACH_PREMIUM_TEAMS, team)) return "premium";
  return null;
}

/** May this team use the AI coach at all? */
export async function aiAllowed(team: string): Promise<boolean> {
  return (await aiTier(team)) !== null;
}

/** Called once for each delivered proposal beyond the month's included ones ("premium"). */
export async function onExtraProposal(team: string): Promise<void> {
  void team; // TODO(#52): reportAiUsage(team)
}

const envInt = (v: string | undefined, def: number) => {
  const n = Number(v);
  return v !== undefined && v.trim() !== "" && Number.isInteger(n) && n >= 0 ? n : def;
};

/** Proposals a month included in "premium" (env AI_QUOTA_INCLUDED, default 30). */
export const includedPerMonth = () => envInt(process.env.AI_QUOTA_INCLUDED, 30);
/** Price in kronor of each proposal beyond the included ones (env AI_OVERAGE_SEK, default 2). */
export const overageSek = () => envInt(process.env.AI_OVERAGE_SEK, 2);
/** Fair use: proposals a team may ask for in 24 hours, any tier (env AI_DAILY_CEILING, default 60). */
export const dailyCeiling = () => envInt(process.env.AI_DAILY_CEILING, 60);
