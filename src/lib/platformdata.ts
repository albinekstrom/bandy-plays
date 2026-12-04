/* What /platform reads about clubs, teams, accounts and plays: read-only, across all teams
   (the coaches' stores only ever see one team). Writes go through the stores themselves
   (users.ts, plans.ts, accountflags.ts). Last sign-in and lock come from accountflags.ts.
   Neon when DATABASE_URL is set, otherwise the .data/*.json files (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson } from "./jsonfile";
import { usersReady, TEAM_NAME, OPERATOR, type Role } from "./users";
import { FIRST_TEAM, type Club, type Team } from "./teams";
import { accountFlags } from "./accountflags";

export type TeamInfo = Team & { clubName: string | null; coaches: number; plays: number; lastActivity: string | null };
export type Person = { name: string; role: Role; twoFactor: boolean; lastLogin: string | null; lockedAt: string | null };
export type Account = Person & { teams: string[] };

interface Backend {
  clubs(): Promise<Club[]>;
  /** Every team (the first team under its shown name), oldest first, with its trainer count. */
  teams(): Promise<(Team & { clubName: string | null; coaches: number })[]>;
  /** Plays per team and the latest save. */
  playStats(): Promise<Map<string, { plays: number; last: string | null }>>;
  /** Every account but the operator, with its teams (the first team's TEAM_NAME: the first team). */
  people(): Promise<{ name: string; role: Role; twoFactor: boolean; teams: string[] }[]>;
  /** When each account was made (users.created_at; the file store has none). */
  created(): Promise<Map<string, string>>;
}

/* ---------- file store ---------- */
const DIR = () => join(process.cwd(), ".data");
type URec = { name: string; role?: Role; totpOn?: string; teams?: string[] };
const fileStore: Backend = {
  async clubs() { return (await readJson<{ clubs: Club[] }>(join(DIR(), "teams.json"), { clubs: [] })).clubs; },
  async teams() {
    const [{ clubs = [], teams = [] }, users, settings] = await Promise.all([
      readJson<{ clubs?: Club[]; teams?: Team[] }>(join(DIR(), "teams.json"), {}),
      readJson<URec[]>(join(DIR(), "users.json"), []),
      readJson<Record<string, string>>(join(DIR(), "settings.json"), {}),
    ]);
    return [...teams].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).map(t => ({
      ...t,
      name: (t.id === FIRST_TEAM ? settings.teamName : null) ?? t.name,
      clubName: clubs.find(c => c.id === t.clubId)?.name ?? null,
      coaches: users.filter(u => u.role === "admin" && u.teams?.includes(t.id)).length,
    }));
  },
  async playStats() {
    const out = new Map<string, { plays: number; last: string | null }>();
    for (const p of await readJson<{ teamId?: string; updatedAt: string }[]>(join(DIR(), "plays.json"), [])) {
      const team = p.teamId ?? FIRST_TEAM, s = out.get(team) ?? { plays: 0, last: null };
      s.plays++;
      if (!s.last || p.updatedAt > s.last) s.last = p.updatedAt;
      out.set(team, s);
    }
    return out;
  },
  async people() {
    return (await readJson<URec[]>(join(DIR(), "users.json"), [])).filter(u => u.role !== OPERATOR).map(u => ({
      name: u.name, role: u.role ?? "player", twoFactor: !!u.totpOn,
      teams: u.teams?.length ? u.teams : u.name === TEAM_NAME ? [FIRST_TEAM] : [],
    })).sort((a, b) => a.name.localeCompare(b.name));
  },
  async created() { return new Map(); },
};

/* ---------- Neon: SELECTs only ---------- */
function neonStore(url: string): Backend {
  const sql = neon(url);
  const iso = (v: string | Date | null) => (v ? new Date(v).toISOString() : null);
  return {
    async clubs() {
      const rows = (await sql`SELECT id, name, country, created_at FROM clubs ORDER BY name`) as { id: string; name: string; country: string | null; created_at: string | Date }[];
      return rows.map(r => ({ id: r.id, name: r.name, country: r.country, createdAt: iso(r.created_at)! }));
    },
    async teams() {
      // the first team's name: the old settings row first, as users.ts teamName()
      const rows = (await sql`
        SELECT t.id, coalesce(s.value, t.name) AS name, t.club_id, c.name AS club_name, t.sport, t.created_at,
          (SELECT count(*)::int FROM memberships m JOIN users u ON u.name = m.name WHERE m.team_id = t.id AND u.role = 'admin') AS coaches
        FROM teams t
        LEFT JOIN clubs c ON c.id = t.club_id
        LEFT JOIN settings s ON s.key = 'team_name' AND t.id = ${FIRST_TEAM}
        ORDER BY t.created_at, t.id`) as { id: string; name: string; club_id: string | null; club_name: string | null; sport: string; created_at: string | Date; coaches: number }[];
      return rows.map(r => ({ id: r.id, name: r.name, clubId: r.club_id, sport: r.sport, createdAt: iso(r.created_at)!, clubName: r.club_name, coaches: Number(r.coaches) }));
    },
    async playStats() {
      // the plays table is made by the play store on its first use
      if (!((await sql`SELECT to_regclass('plays') IS NOT NULL AS ok`) as { ok: boolean }[])[0]?.ok) return new Map();
      const rows = (await sql`SELECT coalesce(team_id, ${FIRST_TEAM}) AS team, count(*)::int AS n, max(updated_at) AS last
        FROM plays GROUP BY 1`) as { team: string; n: number; last: string | Date | null }[];
      return new Map(rows.map(r => [r.team, { plays: Number(r.n), last: iso(r.last) }]));
    },
    async people() {
      const rows = (await sql`
        SELECT u.name, u.role, u.totp_enabled_at IS NOT NULL AS tf,
          coalesce(array_agg(m.team_id ORDER BY m.team_id) FILTER (WHERE m.team_id IS NOT NULL), '{}') AS teams
        FROM users u LEFT JOIN memberships m ON m.name = u.name
        WHERE u.role <> ${OPERATOR}
        GROUP BY u.name, u.role, u.totp_enabled_at
        ORDER BY u.name`) as { name: string; role: Role; tf: boolean; teams: string[] }[];
      return rows.map(r => ({ name: r.name, role: r.role, twoFactor: r.tf, teams: r.teams.length ? r.teams : r.name === TEAM_NAME ? [FIRST_TEAM] : [] }));
    },
    async created() {
      const rows = (await sql`SELECT name, created_at FROM users WHERE role <> ${OPERATOR}`) as { name: string; created_at: string | Date }[];
      return new Map(rows.map(r => [r.name, iso(r.created_at)!]));
    },
  };
}

let chosen: Backend | null = null;
async function backend() {
  await usersReady(); // the tables exist and the first team is made
  return (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
}

export async function clubList() { return (await backend()).clubs(); }

/** When each account was made, by name (empty on the file store). */
export async function accountsCreated() { return (await backend()).created(); }

/** Every team with its club, trainers, plays and last save, oldest first. */
export async function teamList(): Promise<TeamInfo[]> {
  const b = await backend();
  const [teams, stats] = await Promise.all([b.teams(), b.playStats()]);
  return teams.map(t => ({ ...t, plays: stats.get(t.id)?.plays ?? 0, lastActivity: stats.get(t.id)?.last ?? null }));
}

/** Every account but the operator, with its teams, two-factor, last sign-in and lock. */
export async function accountList(): Promise<Account[]> {
  const b = await backend();
  const [people, flags] = await Promise.all([b.people(), accountFlags().all()]);
  return people.map(p => ({ ...p, lastLogin: flags.get(p.name)?.lastLogin ?? null, lockedAt: flags.get(p.name)?.lockedAt ?? null }));
}
