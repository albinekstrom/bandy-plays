/* Where a team's plan lives (the rules: access.ts). Its own tables, not columns on `teams`:
   one row per team, written by the operator (/platform) and by Stripe's webhook; a team
   without a row is on Gratis (so making a team needs no change here).

   - team_status: the current status and last day, one row per team, and the team's Stripe
     customer, subscription and the time of the last Stripe event applied (stripe_event_at,
     so an older event that arrives late never undoes a newer one), and the paid tier
     (premium | premium_unlimited, access.ts; set by Stripe). A status change also writes a
     team_status_history row, in the same statement or transaction. Both only ever
     INSERT/UPDATE; the Stripe and tier columns were added later (ADD COLUMN IF NOT EXISTS).
   - team_notes: the operator's internal notes, append-only.
   - stripe_events: the ids of the Stripe events handled (the webhook is idempotent). A row is
     claimed before an event is handled and removed again only if handling it failed, so
     Stripe's retry runs it once more.
   - The first team (from before teams) gets "gift" (Fri premium) without an end once, on the
     first init, and only if it has no status yet (an existing row, older ids included, is
     never overwritten).
   Neon when DATABASE_URL is set, otherwise .data/plans.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { FIRST_TEAM } from "./teams";
import type { Plan, Tier } from "./access";

/** The team's link to Stripe (all null until it has been to Checkout). */
export type Billing = { customer: string | null; subscription: string | null; eventAt: number | null };
/** A stored status: `status` as written (an older version's ids included: access.ts normalStatus). */
export type PlanRow = { status: string; ends: string | null; tier: string | null; changedAt: string; changedBy: string | null; stripe: Billing };
export type PlanChange = { id: string; at: string; status: string; ends: string | null; tier: string | null; by: string | null; reason: string | null };
export type TeamNote = { id: string; at: string; by: string; body: string };
/** What one Stripe event does to a team: its ids and tier (null = keep), a new plan (null =
    keep the status), the event's time (seconds) and type (the history's reason). */
export type StripeChange = { plan: Plan | null; tier: Tier | null; customer: string | null; subscription: string | null; eventAt: number; reason: string };
export const MAX_NOTE = 2000;
export const STRIPE_ACTOR = "stripe";

export interface PlanStore {
  /** The team's stored status, or null (then it is on Gratis). */
  get(team: string): Promise<PlanRow | null>;
  /** Every stored status, by team. */
  all(): Promise<Map<string, PlanRow>>;
  /** Set the status and write it to the history, atomically (the Stripe columns and tier stay). */
  set(team: string, plan: Plan, by: string, reason: string): Promise<void>;
  /** The team's status changes, newest first. */
  history(team: string): Promise<PlanChange[]>;
  addNote(team: string, by: string, body: string): Promise<void>;
  /** Newest first. */
  notes(team: string): Promise<TeamNote[]>;
  /** The team a Stripe subscription (first) or customer belongs to. */
  teamOfStripe(ids: { customer: string | null; subscription: string | null }): Promise<string | null>;
  /** Apply a Stripe event to the team, atomically: ids, tier, the event's time and (if `plan`
      or the tier differs from the stored one) the status with a history row. false: the team
      has already had a newer Stripe event, and nothing was written. */
  applyStripe(team: string, change: StripeChange): Promise<boolean>;
  /** Claim a Stripe event id: false if it was claimed before (handled, or being handled). */
  claimEvent(id: string, type: string): Promise<boolean>;
  /** Give a claim back (handling it failed: Stripe's retry runs it again). */
  releaseEvent(id: string): Promise<void>;
}

const SYSTEM = "system";
// serialises init() across concurrent cold starts (users.ts has 7_331_001 and 7_331_002)
const INIT_LOCK = 7_331_004;
const FIRST: Plan = { status: "gift", ends: null };
const NO_BILLING: Billing = { customer: null, subscription: null, eventAt: null };
const BASIC: Plan = { status: "basic", ends: null };
const same = (a: { status: string; ends: string | null } | null, b: Plan) => !!a && a.status === b.status && a.ends === b.ends;
/** Does the change touch the status, its date or the tier (then it is written to the history)? */
const changes = (row: { status: string; ends: string | null; tier?: string | null } | null, c: StripeChange) =>
  (!!c.plan && !same(row, c.plan)) || (!!c.tier && c.tier !== (row?.tier ?? null));

/* ---------- file store (dev) ---------- */

const FILE = join(process.cwd(), ".data", "plans.json");
type FileRow = Omit<PlanRow, "stripe" | "tier"> & { stripe?: Billing; tier?: string | null };
type FileData = {
  status: Record<string, FileRow>;
  history: (Omit<PlanChange, "tier"> & { tier?: string | null; team: string })[];
  notes: (TeamNote & { team: string })[];
  stripeEvents: Record<string, { type: string; at: string }>;
};
const readAll = async (): Promise<FileData> => {
  const d = await readJson<Partial<FileData>>(FILE, {});
  return { status: d.status ?? {}, history: d.history ?? [], notes: d.notes ?? [], stripeEvents: d.stripeEvents ?? {} };
};
const fromFile = (r: FileRow): PlanRow => ({ ...r, tier: r.tier ?? null, stripe: { ...NO_BILLING, ...r.stripe } });
const nextId = (list: { id: string }[]) => String(list.length ? Number(list[list.length - 1].id) + 1 : 1);
function record(d: FileData, team: string, plan: Plan, by: string, reason: string, tier?: Tier | null) {
  const at = new Date().toISOString();
  const row: FileRow = { ...d.status[team], status: plan.status, ends: plan.ends, changedAt: at, changedBy: by };
  if (tier) row.tier = tier;
  d.status[team] = row;
  d.history.push({ id: nextId(d.history), team, at, status: plan.status, ends: plan.ends, tier: row.tier ?? null, by, reason });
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
  const change = async <T>(fn: (d: FileData) => T | Promise<T>) => {
    await init();
    return locked(FILE, async () => {
      const d = await readAll();
      const out = await fn(d);
      await writeJson(FILE, d);
      return out;
    });
  };
  return {
    async get(team) { await init(); const r = (await readAll()).status[team]; return r ? fromFile(r) : null; },
    async all() { await init(); return new Map(Object.entries((await readAll()).status).map(([k, r]) => [k, fromFile(r)])); },
    async set(team, plan, by, reason) { await change(d => record(d, team, plan, by, reason)); },
    async history(team) {
      await init();
      return (await readAll()).history.filter(h => h.team === team).reverse().map(({ team: _t, ...h }) => { void _t; return { ...h, tier: h.tier ?? null }; });
    },
    async addNote(team, by, body) {
      await change(d => { d.notes.push({ id: nextId(d.notes), team, at: new Date().toISOString(), by, body }); });
    },
    async notes(team) {
      return (await readAll()).notes.filter(n => n.team === team).reverse().map(({ team: _t, ...n }) => { void _t; return n; });
    },
    async teamOfStripe({ customer, subscription }) {
      await init();
      const rows = Object.entries((await readAll()).status);
      return (subscription && rows.find(([, r]) => r.stripe?.subscription === subscription)?.[0])
        || (customer && rows.find(([, r]) => r.stripe?.customer === customer)?.[0]) || null;
    },
    async applyStripe(team, c) {
      return change(d => {
        const row = d.status[team];
        const was = row?.stripe?.eventAt ?? null;
        if (was !== null && was > c.eventAt) return false;
        // as in the Neon store: a history row only when the status, its date or the tier changes
        if (changes(row ?? null, c)) record(d, team, c.plan ?? (row ? { status: row.status, ends: row.ends } as Plan : BASIC), STRIPE_ACTOR, c.reason, c.tier);
        else if (!row) d.status[team] = { status: "basic", ends: null, changedAt: new Date().toISOString(), changedBy: STRIPE_ACTOR };
        const r = d.status[team];
        r.stripe = {
          customer: c.customer ?? r.stripe?.customer ?? null,
          subscription: c.subscription ?? r.stripe?.subscription ?? null,
          eventAt: Math.max(c.eventAt, was ?? 0),
        };
        return true;
      });
    },
    async claimEvent(id, type) {
      return change(d => {
        if (d.stripeEvents[id]) return false;
        d.stripeEvents[id] = { type, at: new Date().toISOString() };
        return true;
      });
    },
    async releaseEvent(id) { await change(d => { delete d.stripeEvents[id]; }); },
  };
}

/* ---------- Neon ---------- */

type Row = {
  team_id: string; status: string; ends_on: string | null; changed_at: string | Date; changed_by: string | null;
  stripe_customer: string | null; stripe_subscription: string | null; stripe_event_at: string | number | null; tier: string | null;
};
const toRow = (r: Row): PlanRow => ({
  status: r.status, ends: r.ends_on, tier: r.tier, changedAt: new Date(r.changed_at).toISOString(), changedBy: r.changed_by,
  stripe: { customer: r.stripe_customer, subscription: r.stripe_subscription, eventAt: r.stripe_event_at === null ? null : Number(r.stripe_event_at) },
});

function neonStore(url: string): PlanStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // new tables and columns only; the one write is the first team's row (and its history), once.
  // One transaction behind a lock, so concurrent cold starts run it one after another (two
  // parallel CREATE ... IF NOT EXISTS can still collide on the catalog's unique index)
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
    // Stripe and the tier (added after the first version of the table)
    sql`ALTER TABLE team_status ADD COLUMN IF NOT EXISTS stripe_customer text`,
    sql`ALTER TABLE team_status ADD COLUMN IF NOT EXISTS stripe_subscription text`,
    sql`ALTER TABLE team_status ADD COLUMN IF NOT EXISTS stripe_event_at bigint`,
    sql`ALTER TABLE team_status ADD COLUMN IF NOT EXISTS tier text`,
    sql`CREATE INDEX IF NOT EXISTS team_status_stripe_customer ON team_status (stripe_customer)`,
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
    sql`ALTER TABLE team_status_history ADD COLUMN IF NOT EXISTS tier text`,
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
    sql`
      CREATE TABLE IF NOT EXISTS stripe_events (
        id text PRIMARY KEY,
        type text NOT NULL,
        received_at timestamptz NOT NULL DEFAULT now()
      )`,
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
  const get = async (team: string) => {
    await init();
    const r = ((await sql`SELECT team_id, status, ends_on::text AS ends_on, changed_at, changed_by, stripe_customer, stripe_subscription, stripe_event_at, tier
      FROM team_status WHERE team_id = ${team}`) as Row[])[0];
    return r ? toRow(r) : null;
  };
  return {
    get,
    async all() {
      await init();
      const rows = (await sql`SELECT team_id, status, ends_on::text AS ends_on, changed_at, changed_by, stripe_customer, stripe_subscription, stripe_event_at, tier
        FROM team_status`) as Row[];
      return new Map(rows.map(r => [r.team_id, toRow(r)]));
    },
    async set(team, plan, by, reason) {
      await init();
      await sql.transaction([
        sql`INSERT INTO team_status (team_id, status, ends_on, changed_at, changed_by) VALUES (${team}, ${plan.status}, ${plan.ends}::date, now(), ${by})
            ON CONFLICT (team_id) DO UPDATE SET status = EXCLUDED.status, ends_on = EXCLUDED.ends_on, changed_at = EXCLUDED.changed_at, changed_by = EXCLUDED.changed_by`,
        // the tier stays the team's (Stripe sets it); the history row says which it was
        sql`INSERT INTO team_status_history (team_id, status, ends_on, tier, changed_by, reason)
            SELECT ${team}, ${plan.status}, ${plan.ends}::date, (SELECT tier FROM team_status WHERE team_id = ${team}), ${by}, ${reason}`,
      ]);
    },
    async history(team) {
      await init();
      const rows = (await sql`SELECT id::text AS id, at, status, ends_on::text AS ends_on, tier, changed_by, reason FROM team_status_history
        WHERE team_id = ${team} ORDER BY id DESC`) as { id: string; at: string | Date; status: string; ends_on: string | null; tier: string | null; changed_by: string | null; reason: string | null }[];
      return rows.map(r => ({ id: r.id, at: new Date(r.at).toISOString(), status: r.status, ends: r.ends_on, tier: r.tier, by: r.changed_by, reason: r.reason }));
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
    async teamOfStripe({ customer, subscription }) {
      if (!customer && !subscription) return null;
      await init();
      const rows = (await sql`SELECT team_id FROM team_status
        WHERE (${subscription}::text IS NOT NULL AND stripe_subscription = ${subscription}::text)
           OR (${customer}::text IS NOT NULL AND stripe_customer = ${customer}::text)
        ORDER BY (stripe_subscription IS NOT DISTINCT FROM ${subscription}::text) DESC, team_id
        LIMIT 1`) as { team_id: string }[];
      return rows[0]?.team_id ?? null;
    },
    async applyStripe(team, c) {
      await init();
      // what changes is decided against the stored row (read here); a later event is kept out
      // by stripe_event_at in the statement itself
      const now = await get(team);
      const plan = c.plan ?? (now ? { status: now.status, ends: now.ends } as Plan : BASIC);
      const changed = changes(now, c);
      // one statement: the row (ids, tier, time, maybe the status) only if no newer event was
      // applied, and the history row only for a change this statement made
      const rows = (await sql`
        WITH up AS (
          INSERT INTO team_status AS s (team_id, status, ends_on, changed_at, changed_by, stripe_customer, stripe_subscription, stripe_event_at, tier)
          VALUES (${team}, ${plan.status}, ${plan.ends}::date, now(), ${STRIPE_ACTOR}, ${c.customer}::text, ${c.subscription}::text, ${c.eventAt}::bigint, ${c.tier}::text)
          ON CONFLICT (team_id) DO UPDATE SET
            status = CASE WHEN ${changed}::boolean THEN EXCLUDED.status ELSE s.status END,
            ends_on = CASE WHEN ${changed}::boolean THEN EXCLUDED.ends_on ELSE s.ends_on END,
            changed_at = CASE WHEN ${changed}::boolean THEN EXCLUDED.changed_at ELSE s.changed_at END,
            changed_by = CASE WHEN ${changed}::boolean THEN EXCLUDED.changed_by ELSE s.changed_by END,
            stripe_customer = coalesce(EXCLUDED.stripe_customer, s.stripe_customer),
            stripe_subscription = coalesce(EXCLUDED.stripe_subscription, s.stripe_subscription),
            stripe_event_at = EXCLUDED.stripe_event_at,
            tier = coalesce(EXCLUDED.tier, s.tier)
          WHERE s.stripe_event_at IS NULL OR s.stripe_event_at <= EXCLUDED.stripe_event_at
          RETURNING team_id, tier
        ), h AS (
          INSERT INTO team_status_history (team_id, status, ends_on, tier, changed_by, reason)
          SELECT team_id, ${plan.status}, ${plan.ends}::date, tier, ${STRIPE_ACTOR}, ${c.reason} FROM up WHERE ${changed}::boolean
          RETURNING id
        )
        SELECT (SELECT count(*) FROM up)::int AS n`) as { n: number }[];
      return Number(rows[0]?.n) > 0;
    },
    async claimEvent(id, type) {
      await init();
      return ((await sql`INSERT INTO stripe_events (id, type) VALUES (${id}, ${type}) ON CONFLICT (id) DO NOTHING RETURNING id`) as unknown[]).length > 0;
    },
    async releaseEvent(id) {
      await init();
      await sql`DELETE FROM stripe_events WHERE id = ${id}`;
    },
  };
}

/** A new store (tests: a second instance runs its init again). */
export const planStore = (url = process.env.DATABASE_URL): PlanStore => (url ? neonStore(url) : fileStore());
let chosen: PlanStore | null = null;
export const plans = () => (chosen ??= planStore());
