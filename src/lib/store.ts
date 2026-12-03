/* Where plays are kept: Neon Postgres when DATABASE_URL is set,
   otherwise a local JSON file (dev only; Vercel's disk is read-only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import type { Play, PlayData, PlaySummary } from "./types";
import { upgrade } from "./schema";
import { FIRST_TEAM } from "./teams";

/** A team's plays: every method sees and changes only the plays of the team it was made for
    (store(team)); a play of another team is one that isn't there. Plays with no team (from
    before teams, or saved by an older deployment) are the first team's. */
export interface PlayStore {
  list(): Promise<PlaySummary[]>;
  get(id: string): Promise<Play | null>;
  /** Is the play this team's? */
  has(id: string): Promise<boolean>;
  /** One write: the play and its tags (a duplicate carries its original's tags). */
  create(name: string, data: PlayData, tags?: string[]): Promise<Play>;
  /** rev: the revision the edit builds on; if the play was saved since, nothing is written ("conflict"). */
  update(id: string, name: string, data: PlayData, rev?: number): Promise<Play | null | "conflict">;
  /** false when the team has no such play. */
  remove(id: string): Promise<boolean>;
  /** Set (token) or revoke (null) the read-only share link. */
  share(id: string, token: string | null): Promise<void>;
  /** Returns false when the play does not exist. */
  setTags(id: string, tags: string[]): Promise<boolean>;
}

/** What each backend does; `team` is checked in the same read or write. */
interface Backend {
  list(team: string): Promise<PlaySummary[]>;
  get(team: string, id: string): Promise<Play | null>;
  has(team: string, id: string): Promise<boolean>;
  create(team: string, name: string, data: PlayData, tags?: string[]): Promise<Play>;
  update(team: string, id: string, name: string, data: PlayData, rev?: number): Promise<Play | null | "conflict">;
  remove(team: string, id: string): Promise<boolean>;
  share(team: string, id: string, token: string | null): Promise<void>;
  setTags(team: string, id: string, tags: string[]): Promise<boolean>;
  /** The play behind a read-only share link (no login, any team) and its team. */
  byShare(token: string): Promise<{ play: Play; team: string } | null>;
}

const FILE = join(process.cwd(), ".data", "plays.json");

/** File store: a play as stored, with its team (`teamId`; absent = the first team). */
type Rec = Play & { teamId?: string };
const readAll = () => readJson<Rec[]>(FILE, []);
const writeAll = (plays: Rec[]) => writeJson(FILE, plays);
const teamOf = (p: Rec) => p.teamId ?? FIRST_TEAM;
const mine = (team: string, id: string) => (p: Rec) => p.id === id && teamOf(p) === team;
/** The play without its team field, which never goes to a browser. */
const out = ({ teamId: _t, ...p }: Rec): Play => { void _t; return { ...p, ...upgrade(p) }; };

const fileStore: Backend = {
  async list(team) {
    return (await readAll()).filter(p => teamOf(p) === team)
      .map(({ id, name, updatedAt, tags, steps }) => ({ id, name, updatedAt, tags: tags ?? [], steps: Array.isArray(steps) ? steps.length : 0 }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
  async get(team, id) {
    const p = (await readAll()).find(mine(team, id));
    return p ? out(p) : null;
  },
  async has(team, id) {
    return (await readAll()).some(mine(team, id));
  },
  async create(team, name, data, tags = []) {
    return locked(FILE, async () => {
      const plays = await readAll();
      const play: Rec = { ...data, id: crypto.randomUUID(), name, updatedAt: new Date().toISOString(), tags, teamId: team };
      plays.push(play);
      await writeAll(plays);
      return out(play);
    });
  },
  async update(team, id, name, data, rev) {
    return locked(FILE, async () => {
      const plays = await readAll();
      const i = plays.findIndex(mine(team, id));
      if (i < 0) return null;
      const cur = plays[i].revision ?? 0;
      if (rev !== undefined && rev !== cur) return "conflict";
      // the play keeps its team, whatever the data says
      const { teamId } = plays[i];
      plays[i] = { ...plays[i], ...data, id, name, updatedAt: new Date().toISOString(), revision: cur + 1 };
      if (teamId === undefined) delete plays[i].teamId; else plays[i].teamId = teamId;
      await writeAll(plays);
      return out(plays[i]);
    });
  },
  async remove(team, id) {
    return locked(FILE, async () => {
      const plays = await readAll();
      const keep = plays.filter(p => !mine(team, id)(p));
      if (keep.length === plays.length) return false;
      await writeAll(keep);
      return true;
    });
  },
  async share(team, id, token) {
    return locked(FILE, async () => {
      const plays = await readAll();
      const p = plays.find(mine(team, id));
      if (p) { p.shareToken = token; await writeAll(plays); }
    });
  },
  async byShare(token) {
    const found = (await readAll()).find(x => x.shareToken === token);
    return found ? { play: { ...out(found), shareToken: undefined }, team: teamOf(found) } : null;
  },
  async setTags(team, id, tags) {
    return locked(FILE, async () => {
      const plays = await readAll();
      const p = plays.find(mine(team, id));
      if (!p) return false;
      p.tags = tags;
      await writeAll(plays);
      return true;
    });
  },
};

/* One table; the play's pieces and steps live in a jsonb column, its team in team_id
   (null = the first team: every play from before teams; never rewritten). Every query has
   "the play is this team's", coalesce(team_id, FIRST_TEAM) = team, in its WHERE. */
function neonStore(url: string): Backend {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  const init = () => (ready ??= (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS plays (
        id uuid PRIMARY KEY,
        name text NOT NULL,
        data jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`;
    await sql`ALTER TABLE plays ADD COLUMN IF NOT EXISTS share_token text`;
    await sql`ALTER TABLE plays ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'`;
    await sql`ALTER TABLE plays ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0`;
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS plays_share_token ON plays (share_token)`;
    await sql`ALTER TABLE plays ADD COLUMN IF NOT EXISTS team_id text`;
  })().catch(e => { ready = null; throw e; }));

  type Row = { id: string; name: string; data: PlayData; updated_at: string | Date; revision?: number | null; share_token?: string | null; tags?: string[] | null; team_id?: string | null };
  const toPlay = (r: Row): Play => ({ ...upgrade(r.data), id: r.id, name: r.name, updatedAt: new Date(r.updated_at).toISOString(), revision: r.revision ?? 0, shareToken: r.share_token ?? null, tags: r.tags ?? [] });
  const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  const has = async (team: string, id: string) => {
    if (!isUuid(id)) return false;
    await init();
    return ((await sql`SELECT 1 FROM plays WHERE id = ${id} AND coalesce(team_id, ${FIRST_TEAM}) = ${team}`) as unknown[]).length > 0;
  };

  return {
    async list(team) {
      await init();
      // the step count is read from the jsonb (nothing is written)
      const rows = (await sql`
        SELECT id, name, updated_at, tags,
          CASE WHEN jsonb_typeof(data->'steps') = 'array' THEN jsonb_array_length(data->'steps') ELSE 0 END AS steps
        FROM plays WHERE coalesce(team_id, ${FIRST_TEAM}) = ${team} ORDER BY updated_at DESC`) as (Omit<Row, "data"> & { steps: number })[];
      return rows.map(r => ({ id: r.id, name: r.name, updatedAt: new Date(r.updated_at).toISOString(), tags: r.tags ?? [], steps: Number(r.steps) || 0 }));
    },
    async get(team, id) {
      if (!isUuid(id)) return null;
      await init();
      const rows = (await sql`SELECT * FROM plays WHERE id = ${id} AND coalesce(team_id, ${FIRST_TEAM}) = ${team}`) as Row[];
      return rows[0] ? toPlay(rows[0]) : null;
    },
    has,
    async create(team, name, data, tags = []) {
      await init();
      const rows = (await sql`
        INSERT INTO plays (id, name, data, tags, team_id) VALUES (${crypto.randomUUID()}, ${name}, ${JSON.stringify(data)}::jsonb, ${tags}::text[], ${team})
        RETURNING *`) as Row[];
      return toPlay(rows[0]);
    },
    async update(team, id, name, data, rev) {
      if (!isUuid(id)) return null;
      await init();
      // data || new: keys an older app version doesn't send are kept; team_id is never written
      const r = rev ?? null;
      const rows = (await sql`
        UPDATE plays SET name = ${name}, data = data || ${JSON.stringify(data)}::jsonb, updated_at = now(), revision = revision + 1
        WHERE id = ${id} AND coalesce(team_id, ${FIRST_TEAM}) = ${team} AND (${r}::int IS NULL OR revision = ${r}::int)
        RETURNING *`) as Row[];
      if (rows[0]) return toPlay(rows[0]);
      return (await has(team, id)) ? "conflict" : null;
    },
    async remove(team, id) {
      if (!isUuid(id)) return false;
      await init();
      return ((await sql`DELETE FROM plays WHERE id = ${id} AND coalesce(team_id, ${FIRST_TEAM}) = ${team} RETURNING id`) as unknown[]).length > 0;
    },
    async share(team, id, token) {
      if (!isUuid(id)) return;
      await init();
      await sql`UPDATE plays SET share_token = ${token} WHERE id = ${id} AND coalesce(team_id, ${FIRST_TEAM}) = ${team}`;
    },
    async byShare(token) {
      await init();
      const rows = (await sql`SELECT * FROM plays WHERE share_token = ${token}`) as Row[];
      return rows[0] ? { play: { ...toPlay(rows[0]), shareToken: undefined }, team: rows[0].team_id ?? FIRST_TEAM } : null;
    },
    async setTags(team, id, tags) {
      if (!isUuid(id)) return false;
      await init();
      const rows = (await sql`UPDATE plays SET tags = ${tags}::text[] WHERE id = ${id} AND coalesce(team_id, ${FIRST_TEAM}) = ${team} RETURNING id`) as { id: string }[];
      return rows.length > 0;
    },
  };
}

let chosen: Backend | null = null;
function backend(): Backend {
  if (!chosen) {
    const url = process.env.DATABASE_URL;
    if (url) chosen = neonStore(url);
    else if (process.env.VERCEL) throw new Error("DATABASE_URL is not set");
    else chosen = fileStore;
  }
  return chosen;
}

/** The plays of `team` (the signed-in user's: currentUser().team). */
export function store(team: string): PlayStore {
  if (!team) throw new Error("store() needs a team");
  const b = backend();
  return {
    list: () => b.list(team),
    get: id => b.get(team, id),
    has: id => b.has(team, id),
    create: (name, data, tags) => b.create(team, name, data, tags),
    update: (id, name, data, rev) => b.update(team, id, name, data, rev),
    remove: id => b.remove(team, id),
    share: (id, token) => b.share(team, id, token),
    setTags: (id, tags) => b.setTags(team, id, tags),
  };
}

/** The play behind a read-only share link (/dela/<token>, no login) and the team it is from. */
export const sharedPlay = (token: string) => backend().byShare(token);
