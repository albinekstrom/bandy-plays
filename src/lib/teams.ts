/* Clubs and teams: a club (e.g. "Surte BK") has one or more teams; every play, trainer, team
   account, invite and team setting belongs to one team, and a team never sees another's.
   Accounts stay keyed by users.name (lowercase) everywhere; a club only groups teams. The tables live with the accounts (users.ts: `clubs`, `teams`,
   `memberships`); plays carry `team_id` (store.ts), invites too (invites.ts).

   - The first team holds everything from before teams: plays and invites with no team_id
     (null = FIRST_TEAM, also for whatever an older deployment writes during a deploy), the
     account TEAM_NAME ("laget") and the settings rows under their old global keys.
   - Other teams keep their settings under "team:<id>:<key>" (settingKey) and get a team
     account of their own (newTeamAccountName). */
import { randomInt } from "node:crypto";

export const FIRST_TEAM = "first";
/** The first team's name when the old settings row team_name was never set. */
export const FIRST_TEAM_NAME = "Surte BK Vildkatterna";
/** The first team's club. */
export const FIRST_CLUB = "first";
export const FIRST_CLUB_NAME = "Surte BK";
export const FIRST_CLUB_COUNTRY = "SE";

export type Club = { id: string; name: string; country: string | null; createdAt: string };
export type Team = { id: string; name: string; clubId: string | null; sport: string; createdAt: string };

/** The settings row for a team's value: the first team keeps the old global key, so an older
    deployment (during a deploy, or after a rollback) reads and writes the same row. */
export const settingKey = (team: string, key: string) => (team === FIRST_TEAM ? key : `team:${team}:${key}`);

/** The team whose settingKey this is (for `key`), or null. */
export function teamOfKey(stored: string, key: string): string | null {
  if (stored === key) return FIRST_TEAM;
  const pre = "team:", post = ":" + key;
  return stored.startsWith(pre) && stored.endsWith(post) && stored.length > pre.length + post.length
    ? stored.slice(pre.length, -post.length) : null;
}

/** The name of a new team's shared account: "lag" and 8 random letters (an account name
    must be letters only, NAME_RE). The first team's is TEAM_NAME. */
export function newTeamAccountName() {
  let s = "lag";
  for (let i = 0; i < 8; i++) s += String.fromCharCode(97 + randomInt(26));
  return s;
}
