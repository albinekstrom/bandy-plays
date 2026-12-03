/* Where a team's access status lives (the rules: access.ts). Its own tables, not columns on
   `teams`: one row per team that Stripe (#15) will later write too, a team without a row is on
   its default trial (so making a team needs no change here), and the status, its history and
   the notes live in one place.

   - team_status: the current status and last day, one row per team; a change also writes a
     team_status_history row, in the same transaction. Both only ever INSERT/UPDATE.
   - team_notes: the operator's internal notes, append-only.
   - The first team (from before teams) gets "free" without an end once, on the first init,
     and only if it has no status yet: it keeps full access after the deploy.
   Neon when DATABASE_URL is set, otherwise .data/plans.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { FIRST_TEAM } from "./teams";
import type { Plan, Status } from "./access";

export type PlanRow = Plan & { changedAt: string; changedBy: string | null };
export type PlanChange = Plan & { id: string; at: string; by: string | null; reason: string | null };
export type TeamNote = { id: string; at: string; by: string; body: string };
export const MAX_NOTE = 2000;

export interface PlanStore {
  /** The team's stored status, or null (then its default trial counts). */
  get(team: string): Promise<PlanRow | null>;
  /** Every stored status, by team. */
  all(): Promise<Map<string, PlanRow>>;
  /** Set the status and write it to the history, atomically. `reason`: what the operator did. */
  set(team: string, plan: Plan, by: string, reason: string): Promise<void>;
  /** The team's status changes, newest first. */
  history(team: string): Promise<PlanChange[]>;
  addNote(team: string, by: string, body: string): Promise<void>;
  /** Newest first. */
  notes(team: string): Promise<TeamNote[]>;
}

const SYSTEM = "system";
// serialises init() across concurrent cold starts (users.ts has 7_331_001 and 7_331_002)
const INIT_LOCK = 7_331_004;
const FIRST: Plan = { status: "free", ends: null };

/* ---------- file store (dev) ---------- */

const FILE = join(process.cwd(), ".data", "plans.json");
type FileData = {
  status: Record<string, PlanRow>;
  history: (PlanChange & { team: string })[];
  notes: (TeamNote & { team: string })[];
};
const readAll = async (): Promise<FileData> => {
  const d = await readJson<Partial<FileData>>(FILE, {});
  return { status: d.status ?? {}, history: d.history ?? [], notes: d.notes ?? [] };
};
const nextId = (list: { id: string }[]) => String(list.length ? Number(list[list.length - 1].id) + 1 : 1);
function record(d: FileData, team: string, plan: Plan, by: string, reason: string) {
  const at = new Date().toISOString();
  d.status[team] = { status: plan.status, ends: plan.ends, changedAt: at, changedBy: by };
  d.history.push({ id: nextId(d.history), team, at, status: plan.status, ends: plan.ends, by, reason });
}

function fileStore(): PlanStore {
  let ready: Promise<void> | null = null;
  // the first team's status, once (the same rule as the Neon store's init)
  const init = () => (ready ??= locked(FILE, async () => {
    const d = await readAll();
    if (d.status[FIRST_TEAM]) return;
    record(d, FIRST_TEAM, FIRST, SYSTEM, "first-team");
    await writeJson(FILE, d);
  }).catch(e => { ready = null; throw e; }));
  return {
    async get(team) { await init(); return (await readAll()).status[team] ?? null; },
    async all() { await init(); return new Map(Object.entries((await readAll()).status)); },
    async set(team, plan, by, reason) {
      await init();
      await locked(FILE, async () => {
        const d = await readAll();
        record(d, team, plan, by, reason);
        await writeJson(FILE, d);
      });
    },
    async history(team) {
      await init();
      return (await readAll()).history.filter(h => h.team === team).reverse().map(({ team: _t, ...h }) => { void _t; return h; });
    },
    async addNote(team, by, body) {
      await locked(FILE, async () => {
        const d = await readAll();
        d.notes.push({ id: nextId(d.notes), team, at: new Date().toISOString(), by, body });
        await writeJson(FILE, d);
      });
    },
    async notes(team) {
      return (await readAll()).notes.filter(n => n.team === team).reverse().map(({ team: _t, ...n }) => { void _t; return n; });
    },
  };
}

/* ---------- Neon ---------- */

type Row = { team_id: string; status: Status; ends_on: string | null; changed_at: string | Date; changed_by: string | null };
const toRow = (r: Row): PlanRow => ({ status: r.status, ends: r.ends_on, changedAt: new Date(r.changed_at).toISOString(), changedBy: r.changed_by });

function neonStore(url: string): PlanStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // new tables only; the one write is the first team's row (and its history), once. One
  // transaction behind a lock, so concurrent cold starts run it one after another (two parallel
  // CREATE ... IF NOT EXISTS can still collide on the catalog's unique index)
  const init = () => (ready ??= sql.transaction([
    sql`SELECT pg_advisory_xact_lock(${INIT_LOCK})`,
    sql`
      CREATE TABLE IF NOT EXISTS team_status (
        team_id text PRIMARY KEY,
        status text NOT NULL,
        ends_on date,
        changed_at timestamptz NOT NULL DEFAULT now(),
        changed_by text
      )`,
    sql`
      CREATE TABLE IF NOT EXISTS team_status_history (
        id bigserial PRIMARY KEY,
        team_id text NOT NULL,
        at timestamptz NOT NULL DEFAULT now(),
        status text NOT NULL,
        ends_on date,
        changed_by text,
        reason text
      )`,
    sql`CREATE INDEX IF NOT EXISTS team_status_history_team ON team_status_history (team_id, id)`,
    sql`
      CREATE TABLE IF NOT EXISTS team_notes (
        id bigserial PRIMARY KEY,
        team_id text NOT NULL,
        at timestamptz NOT NULL DEFAULT now(),
        changed_by text NOT NULL,
        body text NOT NULL
      )`,
    sql`CREATE INDEX IF NOT EXISTS team_notes_team ON team_notes (team_id, id)`,
    // one statement: the history row only for a status this insert made (a second run, or a
    // team that already has a status, writes nothing)
    sql`
      WITH made AS (
        INSERT INTO team_status (team_id, status, ends_on, changed_by) VALUES (${FIRST_TEAM}, ${FIRST.status}, NULL, ${SYSTEM})
        ON CONFLICT (team_id) DO NOTHING RETURNING team_id, status, ends_on
      )
      INSERT INTO team_status_history (team_id, status, ends_on, changed_by, reason)
      SELECT team_id, status, ends_on, ${SYSTEM}, 'first-team' FROM made`,
  ]).catch(e => { ready = null; throw e; }));
  return {
    async get(team) {
      await init();
      const r = ((await sql`SELECT team_id, status, ends_on::text AS ends_on, changed_at, changed_by FROM team_status WHERE team_id = ${team}`) as Row[])[0];
      return r ? toRow(r) : null;
    },
    async all() {
      await init();
      const rows = (await sql`SELECT team_id, status, ends_on::text AS ends_on, changed_at, changed_by FROM team_status`) as Row[];
      return new Map(rows.map(r => [r.team_id, toRow(r)]));
    },
    async set(team, plan, by, reason) {
      await init();
      await sql.transaction([
        sql`INSERT INTO team_status (team_id, status, ends_on, changed_at, changed_by) VALUES (${team}, ${plan.status}, ${plan.ends}::date, now(), ${by})
            ON CONFLICT (team_id) DO UPDATE SET status = EXCLUDED.status, ends_on = EXCLUDED.ends_on, changed_at = EXCLUDED.changed_at, changed_by = EXCLUDED.changed_by`,
        sql`INSERT INTO team_status_history (team_id, status, ends_on, changed_by, reason) VALUES (${team}, ${plan.status}, ${plan.ends}::date, ${by}, ${reason})`,
      ]);
    },
    async history(team) {
      await init();
      const rows = (await sql`SELECT id::text AS id, at, status, ends_on::text AS ends_on, changed_by, reason FROM team_status_history
        WHERE team_id = ${team} ORDER BY id DESC`) as { id: string; at: string | Date; status: Status; ends_on: string | null; changed_by: string | null; reason: string | null }[];
      return rows.map(r => ({ id: r.id, at: new Date(r.at).toISOString(), status: r.status, ends: r.ends_on, by: r.changed_by, reason: r.reason }));
    },
    async addNote(team, by, body) {
      await init();
      await sql`INSERT INTO team_notes (team_id, changed_by, body) VALUES (${team}, ${by}, ${body})`;
    },
    async notes(team) {
      await init();
      const rows = (await sql`SELECT id::text AS id, at, changed_by, body FROM team_notes WHERE team_id = ${team} ORDER BY id DESC`) as { id: string; at: string | Date; changed_by: string; body: string }[];
      return rows.map(r => ({ id: r.id, at: new Date(r.at).toISOString(), by: r.changed_by, body: r.body }));
    },
  };
}

/** A new store (tests: a second instance runs its init again). */
export const planStore = (url = process.env.DATABASE_URL): PlanStore => (url ? neonStore(url) : fileStore());
let chosen: PlanStore | null = null;
export const plans = () => (chosen ??= planStore());
