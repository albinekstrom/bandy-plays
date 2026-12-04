/* Clubs that pay for their teams (#60): club admins, the requests to become one, and the
   club's own Stripe subscription with Premium licences it hands to its teams.

   - club_admins (club_id, name): a coach (users.role 'admin') who is in one of the club's
     teams. Read through users and memberships every time, so an account that is removed,
     demoted or moved out of the club is no club admin any more; the operator and a team
     account never are (the role check). The last one can be replaced, never removed.
   - club_admin_requests: a coach asks to become club admin (Inställningar). One pending
     request per coach and club. Decided by the club's admins in the app, or by the operator
     (/platform/klubbar) when the club has none, or after ADMIN_WINDOW_DAYS. Approving adds
     the admin in the same transaction.
   - club_admin_verifications: the operator's "verify through the club's official address":
     only the SHA-256 of a 32-byte token, VERIFY_DAYS, used once (one atomic UPDATE); a new
     one for the same request ends the older unused ones.
   - clubs.official_domain: the club's own mail domain, typed by the operator (a signal).
   - club_billing: one row per club with its Stripe customer and subscription, its status
     (premium | cancelled | past_due | basic, read by access.ts premiumOf like a team's), the
     licences bought per tier, and two Stripe cursors ((created, id) order, as plans.ts): one
     for the status and ids, one for the quantities and how it is paid (only events that carry
     a subscription's items move it, so a Checkout or invoice event never blocks them), and
     when the club first paid (paid_at; until then an invoice purchase is capped). Only
     Stripe's webhook writes the status and quantities.
   - club_licences: which team has one of the club's licences, and which tier. Never more per
     tier than the club has bought, and only while the club's subscription runs: assign() and
     move() check both under a lock per club, and when Stripe lowers a quantity the newest
     assignments beyond it go in the same transaction.
   Everything here is new tables and one new nullable column (ADD COLUMN IF NOT EXISTS), made
   in one transaction behind an advisory lock. Nothing touches plays or team_status.
   Neon when DATABASE_URL is set, otherwise .data/clubs.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { usersReady, type Role } from "./users";
import type { Plan, Tier } from "./access"; // types only: access.ts reads this store
import { isClubRole, type ClubRole } from "./clubroles";
export { CLUB_ROLES, isClubRole, type ClubRole } from "./clubroles";

/** Days a request waits for the club's own admins before the operator may decide it. */
export const ADMIN_WINDOW_DAYS = 7;
/** Days the operator's verification link to the club's official address works. */
export const VERIFY_DAYS = 7;
export const VERIFY_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes in base64url
export const MAX_REQUEST_NOTE = 500;
/** A phone number as typed, if it is one: digits with spaces, dashes, brackets and a leading +; 6-15 digits. */
export function normalPhone(raw: string): string | null {
  const s = raw.trim().replace(/\s+/g, " ");
  const digits = s.replace(/\D/g, "").length;
  return s.length <= 30 && /^\+?[0-9][0-9 ()-]*[0-9]$/.test(s) && digits >= 6 && digits <= 15 ? s : null;
}
/** Licences a club can hold per tier. */
export const MAX_LICENCES = 200;
/** Licences per tier on an invoice until the club has paid once (a first unpaid invoice stays sane). */
export const FIRST_INVOICE_CAP = 20;

export type ClubAdmin = { name: string; addedAt: string; addedBy: string | null };
export type RequestStatus = "pending" | "approved" | "denied";
export type ClubRequest = {
  id: string; club: string; name: string; email: string; note: string | null; locale: string | null;
  /** The role in the club and the phone the form asked for (null: a request from before they were asked). */
  role: ClubRole | null; phone: string | null;
  status: RequestStatus; createdAt: string; decidedAt: string | null; decidedBy: string | null; how: string | null;
};
export type Quantities = { premium: number; premium_unlimited: number };
export type ClubBilling = {
  club: string; status: string; ends: string | null; qty: Quantities; collection: "card" | "invoice" | null;
  customer: string | null; subscription: string | null; eventAt: number | null; eventId: string | null;
  /** The quantities' own cursor (see above). */
  qtyAt: number | null; qtyId: string | null;
  /** When the club first paid (an invoice or a Checkout), or null. */
  paidAt: string | null;
};
export type Licence = { team: string; club: string; tier: Tier; assignedAt: string; assignedBy: string | null; replaced: string | null };
/** A team's club licence and its club's billing (access.ts withClub). */
export type TeamLicence = { club: string; tier: Tier; replaced: string | null; billing: ClubBilling | null };
/** What one Stripe event does to a club (stripe.ts clubChange). null fields: keep. */
export type ClubStripeChange = {
  plan: Plan | null; qty: Quantities | null; collection: "card" | "invoice" | null;
  customer: string | null; subscription: string | null; eventAt: number; eventId: string; reason: string;
  /** The club has paid (invoice.paid, a paid Checkout). */
  paid?: boolean;
};
export type AssignResult = "ok" | "full" | "not-in-club" | "not-running";

export const NO_QTY: Quantities = { premium: 0, premium_unlimited: 0 };
export const emptyBilling = (club: string): ClubBilling =>
  ({ club, status: "basic", ends: null, qty: { ...NO_QTY }, collection: null, customer: null, subscription: null, eventAt: null, eventId: null, qtyAt: null, qtyId: null, paidAt: null });

/** Today in Stockholm (YYYY-MM-DD), as access.ts todayIn. */
const stockholmToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm" }).format(new Date());
/** Does the club's subscription give its licences on `today`? (access.ts clubRunning; the
    webhook writes only premium, cancelled, past_due and basic here.) */
export const billingRuns = (b: { status: string; ends: string | null } | null | undefined, today = stockholmToday()) =>
  !!b && (b.status === "premium" || ((b.status === "cancelled" || b.status === "past_due") && !!b.ends && b.ends >= today));

/** Who may decide a pending request now: the club's admins while it has any and the request
    is younger than ADMIN_WINDOW_DAYS, else the operator. The club's admins may always. */
export function requestRoute(r: { createdAt: string }, hasAdmins: boolean, now = Date.now()): "admins" | "operator" {
  return hasAdmins && now - Date.parse(r.createdAt) < ADMIN_WINDOW_DAYS * 86400_000 ? "admins" : "operator";
}

/** The domain of an address (after the last @), lowercased, or null. */
export const domainOf = (email: string | null | undefined) => {
  const i = email?.lastIndexOf("@") ?? -1;
  return email && i > 0 ? email.slice(i + 1).trim().toLowerCase() || null : null;
};
/** A club's official domain as typed ("https://www.surtebk.se/", "@surtebk.se", "surtebk.se"), or null if it isn't one. */
export function normalDomain(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^@/, "").replace(/^www\./, "").replace(/\/.*$/, "");
  return /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(s) ? s : null;
}
/** Does the address's domain match the club's (also a subdomain of it)? null: no domain to compare with. */
export function domainMatches(email: string, domain: string | null): boolean | null {
  if (!domain) return null;
  const d = domainOf(email);
  return !!d && (d === domain || d.endsWith("." + domain));
}

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const qtyOf = (q: Quantities, tier: Tier) => (tier === "premium_unlimited" ? q.premium_unlimited : q.premium);
/** Is Stripe event (at, id) not older than the last one applied (at, id)? (as plans.ts) */
const notOlder = (was: { at: number | null; id: string | null }, at: number, id: string) =>
  was.at === null || was.at < at || (was.at === at && (was.id ?? "") <= id);

export interface ClubStore {
  /** The club's admins (coaches of the club only), oldest first. */
  admins(club: string): Promise<ClubAdmin[]>;
  isAdmin(club: string, name: string): Promise<boolean>;
  /** Make `name` an admin of `club`: only a coach in one of its teams. false: not allowed (or already one). */
  addAdmin(club: string, name: string, by: string): Promise<boolean>;
  /** Remove one; never the last. */
  removeAdmin(club: string, name: string): Promise<"ok" | "last" | "missing">;
  /** `next` takes `old`'s place, in one step (so the last one can hand over). */
  replaceAdmin(club: string, old: string, next: string, by: string): Promise<"ok" | "missing" | "not-allowed">;

  domain(club: string): Promise<string | null>;
  domains(): Promise<Map<string, string>>;
  setDomain(club: string, domain: string | null): Promise<void>;

  /** A new pending request; "pending": he already has one for this club. */
  createRequest(r: { club: string; name: string; email: string; note: string | null; locale: string | null; role: ClubRole; phone: string }): Promise<{ ok: true; id: string } | { ok: false; why: "pending" }>;
  request(id: string): Promise<ClubRequest | null>;
  /** Newest first; filters are exact. */
  requests(f?: { club?: string; name?: string; status?: RequestStatus }): Promise<ClubRequest[]>;
  /** Decide a pending request (approved: the coach becomes club admin in the same step, if
      he still may). null: not pending (decided already), or he may no longer become one. */
  decide(id: string, status: "approved" | "denied", by: string, how: string): Promise<ClubRequest | null>;

  /** A new verification token for the request (its older unused ones end). Returned only here. */
  createVerification(requestId: string, email: string): Promise<string>;
  /** The unused, unexpired token's request and address. */
  verification(token: string): Promise<{ requestId: string; email: string } | null>;
  /** Use it, atomically: null if used, expired or unknown. */
  useVerification(token: string): Promise<{ requestId: string; email: string } | null>;

  billing(club: string): Promise<ClubBilling | null>;
  allBilling(): Promise<Map<string, ClubBilling>>;
  /** The club a Stripe subscription (first) or customer belongs to. */
  clubOfStripe(ids: { customer: string | null; subscription: string | null }): Promise<string | null>;
  /** The club's customer, once known (kept if it has one). */
  linkCustomer(club: string, customer: string): Promise<void>;
  /** Apply a Stripe event, atomically, unless a newer one was applied; then the newest
      licences beyond a lowered quantity go. */
  applyStripe(club: string, c: ClubStripeChange): Promise<{ applied: boolean; dropped: string[] }>;

  licences(club: string): Promise<Licence[]>;
  /** Every club licence, by team (/platform). */
  allLicences(): Promise<Map<string, Licence>>;
  licenceOf(team: string): Promise<TeamLicence | null>;
  /** Give `team` (of `club`) a licence of `tier` (or move it to that tier), if one is free and
      the club's subscription runs. */
  assign(club: string, team: string, tier: Tier, by: string, replaced?: string | null): Promise<AssignResult>;
  unassign(club: string, team: string): Promise<boolean>;
  /** Move the licence from one of the club's teams to another that has none. */
  move(club: string, from: string, to: string, by: string, replaced?: string | null): Promise<"ok" | "missing" | "taken" | "not-in-club" | "not-running">;
}

/* ---------- file store (dev) ---------- */

const FILE = join(process.cwd(), ".data", "clubs.json");
const USERS = join(process.cwd(), ".data", "users.json");
const TEAMS = join(process.cwd(), ".data", "teams.json");
type Verif = { id: string; requestId: string; email: string; hash: string; createdAt: string; expiresAt: string; usedAt?: string };
type FileData = {
  admins: (ClubAdmin & { club: string })[];
  domains: Record<string, string>;
  requests: ClubRequest[];
  verifications: Verif[];
  billing: Record<string, ClubBilling>;
  licences: Record<string, Licence>;
};
const readAll = async (): Promise<FileData> => {
  const d = await readJson<Partial<FileData>>(FILE, {});
  return { admins: d.admins ?? [], domains: d.domains ?? {}, requests: (d.requests ?? []).map(r => ({ ...r, role: r.role ?? null, phone: r.phone ?? null })), verifications: d.verifications ?? [], billing: d.billing ?? {}, licences: d.licences ?? {} };
};
/** Is `name` a coach (role admin) in one of the club's teams? (users.json, teams.json) */
async function coachOf(club: string, name: string) {
  const [users, { teams = [] }] = await Promise.all([
    readJson<{ name: string; role?: Role; teams?: string[] }[]>(USERS, []),
    readJson<{ teams?: { id: string; clubId: string | null }[] }>(TEAMS, {}),
  ]);
  const u = users.find(x => x.name === name);
  return !!u && u.role === "admin" && teams.some(t => t.clubId === club && !!u.teams?.includes(t.id));
}
const teamInClub = async (club: string, team: string) =>
  ((await readJson<{ teams?: { id: string; clubId: string | null }[] }>(TEAMS, {})).teams ?? []).some(t => t.id === team && t.clubId === club);

function fileStore(): ClubStore {
  const change = <T>(fn: (d: FileData) => T | Promise<T>) => locked(FILE, async () => {
    const d = await readAll();
    const out = await fn(d);
    await writeJson(FILE, d);
    return out;
  });
  const adminsOf = async (d: FileData, club: string) => {
    const out: ClubAdmin[] = [];
    for (const a of d.admins.filter(x => x.club === club)) if (await coachOf(club, a.name)) out.push({ name: a.name, addedAt: a.addedAt, addedBy: a.addedBy });
    return out;
  };
  const open = (v: Verif, now = Date.now()) => !v.usedAt && Date.parse(v.expiresAt) > now;
  const trim = (d: FileData, club: string) => {
    const b = d.billing[club] ?? emptyBilling(club);
    const dropped: string[] = [];
    for (const tier of ["premium", "premium_unlimited"] as Tier[]) {
      const mine = Object.values(d.licences).filter(l => l.club === club && l.tier === tier)
        .sort((a, b2) => a.assignedAt.localeCompare(b2.assignedAt) || a.team.localeCompare(b2.team));
      for (const l of mine.slice(qtyOf(b.qty, tier))) { delete d.licences[l.team]; dropped.push(l.team); }
    }
    return dropped;
  };
  return {
    async admins(club) { return adminsOf(await readAll(), club); },
    async isAdmin(club, name) { return (await readAll()).admins.some(a => a.club === club && a.name === name) && coachOf(club, name); },
    async addAdmin(club, name, by) {
      if (!(await coachOf(club, name))) return false;
      return change(d => {
        if (d.admins.some(a => a.club === club && a.name === name)) return false;
        d.admins.push({ club, name, addedAt: new Date().toISOString(), addedBy: by });
        return true;
      });
    },
    async removeAdmin(club, name) {
      return locked(FILE, async () => {
        const d = await readAll();
        if (!d.admins.some(a => a.club === club && a.name === name)) return "missing" as const;
        if ((await adminsOf(d, club)).filter(a => a.name !== name).length === 0) return "last" as const;
        d.admins = d.admins.filter(a => !(a.club === club && a.name === name));
        await writeJson(FILE, d);
        return "ok" as const;
      });
    },
    async replaceAdmin(club, old, next, by) {
      if (old === next || !(await coachOf(club, next))) return "not-allowed";
      return locked(FILE, async () => {
        const d = await readAll();
        if (!d.admins.some(a => a.club === club && a.name === old)) return "missing" as const;
        d.admins = d.admins.filter(a => !(a.club === club && (a.name === old || a.name === next)));
        d.admins.push({ club, name: next, addedAt: new Date().toISOString(), addedBy: by });
        await writeJson(FILE, d);
        return "ok" as const;
      });
    },
    async domain(club) { return (await readAll()).domains[club] ?? null; },
    async domains() { return new Map(Object.entries((await readAll()).domains)); },
    async setDomain(club, domain) { await change(d => { if (domain) d.domains[club] = domain; else delete d.domains[club]; }); },
    async createRequest(r) {
      return change(d => {
        if (d.requests.some(x => x.club === r.club && x.name === r.name && x.status === "pending")) return { ok: false as const, why: "pending" as const };
        const id = randomUUID();
        d.requests.push({ ...r, id, status: "pending", createdAt: new Date().toISOString(), decidedAt: null, decidedBy: null, how: null });
        return { ok: true as const, id };
      });
    },
    async request(id) { return (await readAll()).requests.find(r => r.id === id) ?? null; },
    async requests(f = {}) {
      return (await readAll()).requests.filter(r => (!f.club || r.club === f.club) && (!f.name || r.name === f.name) && (!f.status || r.status === f.status))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async decide(id, status, by, how) {
      return locked(FILE, async () => {
        const d = await readAll();
        const r = d.requests.find(x => x.id === id && x.status === "pending");
        if (!r) return null;
        if (status === "approved") {
          if (!(await coachOf(r.club, r.name))) return null;
          if (!d.admins.some(a => a.club === r.club && a.name === r.name)) d.admins.push({ club: r.club, name: r.name, addedAt: new Date().toISOString(), addedBy: by });
        }
        Object.assign(r, { status, decidedAt: new Date().toISOString(), decidedBy: by, how });
        await writeJson(FILE, d);
        return { ...r };
      });
    },
    async createVerification(requestId, email) {
      return change(d => {
        const token = newToken(), now = Date.now();
        d.verifications = d.verifications.filter(v => !(v.requestId === requestId && !v.usedAt) && Date.parse(v.expiresAt) > now - 86400_000);
        d.verifications.push({ id: randomUUID(), requestId, email, hash: tokenHash(token), createdAt: new Date(now).toISOString(), expiresAt: new Date(now + VERIFY_DAYS * 86400_000).toISOString() });
        return token;
      });
    },
    async verification(token) {
      const h = tokenHash(token), v = (await readAll()).verifications.find(x => x.hash === h && open(x));
      return v ? { requestId: v.requestId, email: v.email } : null;
    },
    async useVerification(token) {
      return change(d => {
        const h = tokenHash(token), v = d.verifications.find(x => x.hash === h && open(x));
        if (!v) return null;
        v.usedAt = new Date().toISOString();
        return { requestId: v.requestId, email: v.email };
      });
    },
    async billing(club) { const b = (await readAll()).billing[club]; return b ? { ...emptyBilling(club), ...b } : null; },
    async allBilling() { return new Map(Object.entries((await readAll()).billing).map(([k, b]) => [k, { ...emptyBilling(k), ...b }])); },
    async clubOfStripe({ customer, subscription }) {
      const rows = Object.values((await readAll()).billing);
      return (subscription && rows.find(b => b.subscription === subscription)?.club) || (customer && rows.find(b => b.customer === customer)?.club) || null;
    },
    async linkCustomer(club, customer) {
      await change(d => { const b = (d.billing[club] ??= emptyBilling(club)); b.customer ??= customer; });
    },
    async applyStripe(club, c) {
      return change(d => {
        const b = (d.billing[club] = { ...emptyBilling(club), ...d.billing[club] });
        const st = notOlder({ at: b.eventAt, id: b.eventId }, c.eventAt, c.eventId);
        const q = !!c.qty && notOlder({ at: b.qtyAt, id: b.qtyId }, c.eventAt, c.eventId);
        if (c.paid && !b.paidAt) b.paidAt = new Date().toISOString();
        if (!st && !q) return { applied: false, dropped: [] };
        if (st) {
          if (c.plan) { b.status = c.plan.status; b.ends = c.plan.ends; }
          b.customer = c.customer ?? b.customer;
          b.subscription = c.subscription ?? b.subscription;
          b.eventAt = c.eventAt; b.eventId = c.eventId;
        }
        if (q) {
          b.qty = { ...c.qty! };
          if (c.collection) b.collection = c.collection;
          b.qtyAt = c.eventAt; b.qtyId = c.eventId;
        }
        return { applied: true, dropped: trim(d, club) };
      });
    },
    async licences(club) {
      return Object.values((await readAll()).licences).filter(l => l.club === club).sort((a, b) => a.assignedAt.localeCompare(b.assignedAt));
    },
    async allLicences() { return new Map(Object.entries((await readAll()).licences)); },
    async licenceOf(team) {
      const d = await readAll();
      const l = d.licences[team];
      if (!l) return null;
      const b = d.billing[l.club];
      return { club: l.club, tier: l.tier, replaced: l.replaced, billing: b ? { ...emptyBilling(l.club), ...b } : null };
    },
    async assign(club, team, tier, by, replaced = null) {
      if (!(await teamInClub(club, team))) return "not-in-club";
      return change(d => {
        const was = d.licences[team];
        if (was && was.club !== club) return "not-in-club";
        if (!billingRuns(d.billing[club])) return "not-running";
        const used = Object.values(d.licences).filter(l => l.club === club && l.tier === tier && l.team !== team).length;
        if (used >= qtyOf((d.billing[club] ?? emptyBilling(club)).qty, tier)) return "full";
        d.licences[team] = { team, club, tier, assignedAt: was?.tier === tier ? was.assignedAt : new Date().toISOString(), assignedBy: by, replaced: replaced ?? was?.replaced ?? null };
        return "ok";
      });
    },
    async unassign(club, team) {
      return change(d => { if (d.licences[team]?.club !== club) return false; delete d.licences[team]; return true; });
    },
    async move(club, from, to, by, replaced = null) {
      if (!(await teamInClub(club, to))) return "not-in-club";
      return change(d => {
        const l = d.licences[from];
        if (!l || l.club !== club) return "missing";
        if (d.licences[to]) return "taken";
        if (!billingRuns(d.billing[club])) return "not-running";
        delete d.licences[from];
        d.licences[to] = { ...l, team: to, assignedBy: by, replaced };
        return "ok";
      });
    },
  };
}

/* ---------- Neon ---------- */

// serialises init() across concurrent cold starts (users.ts 7_331_001-3, plans.ts 7_331_004,
// accountflags.ts 7_331_005, billing.ts 7_331_006); CLUB_LOCK (with the club) serialises
// licence changes and admin changes per club
const INIT_LOCK = 7_331_007;
const CLUB_LOCK = 7_331_008;

type BillRow = {
  club_id: string; status: string; ends_on: string | null; qty_premium: number; qty_unlimited: number; collection: string | null;
  stripe_customer: string | null; stripe_subscription: string | null; stripe_event_at: string | number | null; stripe_event_id: string | null;
  qty_event_at: string | number | null; qty_event_id: string | null; paid_at: string | Date | null;
};
const toBilling = (r: BillRow): ClubBilling => ({
  club: r.club_id, status: r.status, ends: r.ends_on, qty: { premium: Number(r.qty_premium), premium_unlimited: Number(r.qty_unlimited) },
  collection: r.collection === "card" || r.collection === "invoice" ? r.collection : null,
  customer: r.stripe_customer, subscription: r.stripe_subscription,
  eventAt: r.stripe_event_at === null ? null : Number(r.stripe_event_at), eventId: r.stripe_event_id,
  qtyAt: r.qty_event_at === null ? null : Number(r.qty_event_at), qtyId: r.qty_event_id, paidAt: iso(r.paid_at),
});
type ReqRow = {
  id: string; club_id: string; name: string; email: string; note: string | null; locale: string | null; role: string | null; phone: string | null; status: string;
  created_at: string | Date; decided_at: string | Date | null; decided_by: string | null; how: string | null;
};
const iso = (v: string | Date | null) => (v ? new Date(v).toISOString() : null);
const toRequest = (r: ReqRow): ClubRequest => ({
  id: r.id, club: r.club_id, name: r.name, email: r.email, note: r.note, locale: r.locale,
  role: isClubRole(r.role) ? r.role : null, phone: r.phone ?? null, status: r.status as RequestStatus,
  createdAt: iso(r.created_at)!, decidedAt: iso(r.decided_at), decidedBy: r.decided_by, how: r.how,
});
type LicRow = { team_id: string; club_id: string; tier: string; assigned_at: string | Date; assigned_by: string | null; replaced_subscription: string | null };
const toLicence = (r: LicRow): Licence => ({
  team: r.team_id, club: r.club_id, tier: r.tier === "premium_unlimited" ? "premium_unlimited" : "premium", assignedAt: iso(r.assigned_at)!, assignedBy: r.assigned_by, replaced: r.replaced_subscription,
});

function neonStore(url: string): ClubStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // new tables and one new nullable column on clubs; nothing existing is written
  const init = () => (ready ??= (async () => {
    await usersReady(); // clubs, teams, memberships exist
    await sql.transaction([
      sql`SELECT pg_advisory_xact_lock(${INIT_LOCK})`,
      sql`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS official_domain text`,
      sql`
        CREATE TABLE IF NOT EXISTS club_admins (
          club_id text NOT NULL,
          name text NOT NULL,
          added_at timestamptz NOT NULL DEFAULT now(),
          added_by text,
          PRIMARY KEY (club_id, name)
        )`,
      sql`CREATE INDEX IF NOT EXISTS club_admins_name ON club_admins (name)`,
      sql`
        CREATE TABLE IF NOT EXISTS club_admin_requests (
          id uuid PRIMARY KEY,
          club_id text NOT NULL,
          name text NOT NULL,
          email text NOT NULL,
          note text,
          locale text,
          role text,
          phone text,
          status text NOT NULL DEFAULT 'pending',
          created_at timestamptz NOT NULL DEFAULT now(),
          decided_at timestamptz,
          decided_by text,
          how text
        )`,
      // for a table made before the form asked for them (a test branch)
      sql`ALTER TABLE club_admin_requests ADD COLUMN IF NOT EXISTS role text`,
      sql`ALTER TABLE club_admin_requests ADD COLUMN IF NOT EXISTS phone text`,
      sql`CREATE UNIQUE INDEX IF NOT EXISTS club_admin_requests_open ON club_admin_requests (club_id, name) WHERE status = 'pending'`,
      sql`
        CREATE TABLE IF NOT EXISTS club_admin_verifications (
          id uuid PRIMARY KEY,
          request_id uuid NOT NULL,
          email text NOT NULL,
          token_hash text NOT NULL UNIQUE,
          created_at timestamptz NOT NULL DEFAULT now(),
          expires_at timestamptz NOT NULL,
          used_at timestamptz
        )`,
      sql`
        CREATE TABLE IF NOT EXISTS club_billing (
          club_id text PRIMARY KEY,
          status text NOT NULL DEFAULT 'basic',
          ends_on date,
          qty_premium integer NOT NULL DEFAULT 0,
          qty_unlimited integer NOT NULL DEFAULT 0,
          collection text,
          stripe_customer text,
          stripe_subscription text,
          stripe_event_at bigint,
          stripe_event_id text,
          qty_event_at bigint,
          qty_event_id text,
          paid_at timestamptz,
          changed_at timestamptz NOT NULL DEFAULT now()
        )`,
      // for a table made before these (a test branch)
      sql`ALTER TABLE club_billing ADD COLUMN IF NOT EXISTS qty_event_at bigint`,
      sql`ALTER TABLE club_billing ADD COLUMN IF NOT EXISTS qty_event_id text`,
      sql`ALTER TABLE club_billing ADD COLUMN IF NOT EXISTS paid_at timestamptz`,
      sql`CREATE INDEX IF NOT EXISTS club_billing_customer ON club_billing (stripe_customer)`,
      sql`
        CREATE TABLE IF NOT EXISTS club_licences (
          team_id text PRIMARY KEY,
          club_id text NOT NULL,
          tier text NOT NULL,
          assigned_at timestamptz NOT NULL DEFAULT now(),
          assigned_by text,
          replaced_subscription text
        )`,
      sql`CREATE INDEX IF NOT EXISTS club_licences_club ON club_licences (club_id)`,
    ]);
  })().catch(e => { ready = null; throw e; }));

  // a club admin is a row here and a coach (role admin) in one of the club's teams: checked in
  // every query (EXISTS over users, memberships, teams), never only when the row was written
  const lock = (club: string) => sql`SELECT pg_advisory_xact_lock(${CLUB_LOCK}, hashtext(${club}))`;
  const admins = async (club: string) => {
    await init();
    const rows = (await sql`SELECT a.name, a.added_at, a.added_by FROM club_admins a
      WHERE a.club_id = ${club} AND EXISTS (SELECT 1 FROM users u JOIN memberships m ON m.name = u.name JOIN teams t ON t.id = m.team_id
        WHERE u.name = a.name AND u.role = 'admin' AND t.club_id = a.club_id)
      ORDER BY a.added_at, a.name`) as { name: string; added_at: string | Date; added_by: string | null }[];
    return rows.map(r => ({ name: r.name, addedAt: iso(r.added_at)!, addedBy: r.added_by }));
  };
  const billing = async (club: string) => {
    await init();
    const r = ((await sql`SELECT club_id, status, ends_on::text AS ends_on, qty_premium, qty_unlimited, collection, stripe_customer, stripe_subscription, stripe_event_at, stripe_event_id, qty_event_at, qty_event_id, paid_at FROM club_billing WHERE club_id = ${club}`) as BillRow[])[0];
    return r ? toBilling(r) : null;
  };
  return {
    admins,
    async isAdmin(club, name) {
      await init();
      const rows = (await sql`SELECT 1 FROM club_admins a WHERE a.club_id = ${club} AND a.name = ${name}
        AND EXISTS (SELECT 1 FROM users u JOIN memberships m ON m.name = u.name JOIN teams t ON t.id = m.team_id
          WHERE u.name = ${name} AND u.role = 'admin' AND t.club_id = ${club})`) as unknown[];
      return rows.length > 0;
    },
    async addAdmin(club, name, by) {
      await init();
      const [, rows] = await sql.transaction([
        lock(club),
        sql`INSERT INTO club_admins (club_id, name, added_by)
            SELECT ${club}, ${name}, ${by}
            WHERE EXISTS (SELECT 1 FROM users u JOIN memberships m ON m.name = u.name JOIN teams t ON t.id = m.team_id
              WHERE u.name = ${name} AND u.role = 'admin' AND t.club_id = ${club})
            ON CONFLICT DO NOTHING RETURNING name`,
      ]) as [unknown, unknown[]];
      return rows.length > 0;
    },
    async removeAdmin(club, name) {
      await init();
      // under the club's lock: the count of the others is read after any other change has committed
      const [, rows, still] = await sql.transaction([
        lock(club),
        sql`DELETE FROM club_admins a WHERE a.club_id = ${club} AND a.name = ${name}
            AND EXISTS (SELECT 1 FROM club_admins o WHERE o.club_id = ${club} AND o.name <> ${name}
              AND EXISTS (SELECT 1 FROM users u JOIN memberships m ON m.name = u.name JOIN teams t ON t.id = m.team_id
                WHERE u.name = o.name AND u.role = 'admin' AND t.club_id = ${club}))
            RETURNING a.name`,
        sql`SELECT 1 FROM club_admins WHERE club_id = ${club} AND name = ${name}`,
      ]) as [unknown, unknown[], unknown[]];
      return rows.length ? "ok" : still.length ? "last" : "missing";
    },
    async replaceAdmin(club, old, next, by) {
      if (old === next) return "not-allowed";
      await init();
      // one statement under the club's lock: the new one is inserted only from the old one's
      // DELETE ... RETURNING, which happens only if the new one may be admin
      const [, before, added] = await sql.transaction([
        lock(club),
        sql`SELECT EXISTS (SELECT 1 FROM club_admins WHERE club_id = ${club} AND name = ${old}) AS had`,
        sql`WITH gone AS (
              DELETE FROM club_admins WHERE club_id = ${club} AND name = ${old}
                AND EXISTS (SELECT 1 FROM users u JOIN memberships m ON m.name = u.name JOIN teams t ON t.id = m.team_id
                  WHERE u.name = ${next} AND u.role = 'admin' AND t.club_id = ${club})
              RETURNING club_id
            )
            INSERT INTO club_admins (club_id, name, added_by)
            SELECT club_id, ${next}, ${by} FROM gone
            ON CONFLICT (club_id, name) DO UPDATE SET added_by = EXCLUDED.added_by RETURNING name`,
      ]) as [unknown, { had: boolean }[], unknown[]];
      return added.length ? "ok" : before[0]?.had ? "not-allowed" : "missing";
    },
    async domain(club) {
      await init();
      return ((await sql`SELECT official_domain FROM clubs WHERE id = ${club}`) as { official_domain: string | null }[])[0]?.official_domain ?? null;
    },
    async domains() {
      await init();
      const rows = (await sql`SELECT id, official_domain FROM clubs WHERE official_domain IS NOT NULL`) as { id: string; official_domain: string }[];
      return new Map(rows.map(r => [r.id, r.official_domain]));
    },
    async setDomain(club, domain) {
      await init();
      await sql`UPDATE clubs SET official_domain = ${domain} WHERE id = ${club}`;
    },
    async createRequest(r) {
      await init();
      const id = randomUUID();
      // the partial unique index decides: one pending request per coach and club
      const rows = (await sql`INSERT INTO club_admin_requests (id, club_id, name, email, note, locale, role, phone)
        VALUES (${id}, ${r.club}, ${r.name}, ${r.email}, ${r.note}, ${r.locale}, ${r.role}, ${r.phone})
        ON CONFLICT (club_id, name) WHERE status = 'pending' DO NOTHING RETURNING id`) as unknown[];
      return rows.length ? { ok: true, id } : { ok: false, why: "pending" };
    },
    async request(id) {
      await init();
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
      const r = ((await sql`SELECT * FROM club_admin_requests WHERE id = ${id}::uuid`) as ReqRow[])[0];
      return r ? toRequest(r) : null;
    },
    async requests(f = {}) {
      await init();
      const club = f.club ?? null, name = f.name ?? null, status = f.status ?? null;
      const rows = (await sql`SELECT * FROM club_admin_requests
        WHERE (${club}::text IS NULL OR club_id = ${club}::text) AND (${name}::text IS NULL OR name = ${name}::text)
          AND (${status}::text IS NULL OR status = ${status}::text)
        ORDER BY created_at DESC, id`) as ReqRow[];
      return rows.map(toRequest);
    },
    async decide(id, status, by, how) {
      await init();
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
      const r = ((await sql`SELECT club_id FROM club_admin_requests WHERE id = ${id}::uuid`) as { club_id: string }[])[0];
      if (!r) return null;
      // one transaction under the club's lock: the request is decided only while pending, and
      // an approval only if the coach still may be one (then he is added in the same step)
      const [, rows] = await sql.transaction([
        lock(r.club_id),
        sql`WITH d AS (
              UPDATE club_admin_requests q SET status = ${status}, decided_at = now(), decided_by = ${by}, how = ${how}
              WHERE q.id = ${id}::uuid AND q.status = 'pending'
                AND (${status} = 'denied' OR EXISTS (SELECT 1 FROM users u JOIN memberships m ON m.name = u.name JOIN teams t ON t.id = m.team_id
                  WHERE u.name = q.name AND u.role = 'admin' AND t.club_id = q.club_id))
              RETURNING q.*
            ), added AS (
              INSERT INTO club_admins (club_id, name, added_by)
              SELECT club_id, name, ${by} FROM d WHERE status = 'approved'
              ON CONFLICT DO NOTHING
            )
            SELECT * FROM d`,
      ]) as [unknown, ReqRow[]];
      return rows[0] ? toRequest(rows[0]) : null;
    },
    async createVerification(requestId, email) {
      await init();
      const token = newToken();
      await sql.transaction([
        sql`SELECT pg_advisory_xact_lock(hashtext(${"club-verify:" + requestId}))`,
        sql`DELETE FROM club_admin_verifications WHERE (request_id = ${requestId}::uuid AND used_at IS NULL) OR expires_at < now() - interval '1 day'`,
        sql`INSERT INTO club_admin_verifications (id, request_id, email, token_hash, expires_at)
            VALUES (${randomUUID()}, ${requestId}::uuid, ${email}, ${tokenHash(token)}, now() + make_interval(days => ${VERIFY_DAYS}::int))`,
      ]);
      return token;
    },
    async verification(token) {
      await init();
      const r = ((await sql`SELECT request_id::text AS request_id, email FROM club_admin_verifications
        WHERE token_hash = ${tokenHash(token)} AND used_at IS NULL AND expires_at > now()`) as { request_id: string; email: string }[])[0];
      return r ? { requestId: r.request_id, email: r.email } : null;
    },
    async useVerification(token) {
      await init();
      const r = ((await sql`UPDATE club_admin_verifications SET used_at = now()
        WHERE token_hash = ${tokenHash(token)} AND used_at IS NULL AND expires_at > now()
        RETURNING request_id::text AS request_id, email`) as { request_id: string; email: string }[])[0];
      return r ? { requestId: r.request_id, email: r.email } : null;
    },
    billing,
    async allBilling() {
      await init();
      const rows = (await sql`SELECT club_id, status, ends_on::text AS ends_on, qty_premium, qty_unlimited, collection, stripe_customer, stripe_subscription, stripe_event_at, stripe_event_id, qty_event_at, qty_event_id, paid_at FROM club_billing`) as BillRow[];
      return new Map(rows.map(r => [r.club_id, toBilling(r)]));
    },
    async clubOfStripe({ customer, subscription }) {
      if (!customer && !subscription) return null;
      await init();
      const rows = (await sql`SELECT club_id FROM club_billing
        WHERE (${subscription}::text IS NOT NULL AND stripe_subscription = ${subscription}::text)
           OR (${customer}::text IS NOT NULL AND stripe_customer = ${customer}::text)
        ORDER BY (stripe_subscription IS NOT DISTINCT FROM ${subscription}::text) DESC, club_id LIMIT 1`) as { club_id: string }[];
      return rows[0]?.club_id ?? null;
    },
    async linkCustomer(club, customer) {
      await init();
      await sql`INSERT INTO club_billing (club_id, stripe_customer) VALUES (${club}, ${customer})
        ON CONFLICT (club_id) DO UPDATE SET stripe_customer = coalesce(club_billing.stripe_customer, EXCLUDED.stripe_customer)`;
    },
    async applyStripe(club, c) {
      await init();
      const status = c.plan?.status ?? null, ends = c.plan ? c.plan.ends : null;
      const qp = c.qty ? c.qty.premium : null, qu = c.qty ? c.qty.premium_unlimited : null;
      const paid = !!c.paid, at = c.eventAt, id = c.eventId;
      // the status and ids move only for an event not older than the last one applied to them
      // (the condition repeated per column: no SQL fragments, so the test's Postgres runs it too),
      // the quantities (and how it is paid) only for one that carries them and isn't older than
      // the last that did: an event without items never blocks a later-arriving one with them
      // one transaction under the club's lock: the cursors as they were (for `applied`), the
      // row, then the newest licences beyond the (new) quantities go
      const [, was, , dropped] = await sql.transaction([
        lock(club),
        sql`SELECT stripe_event_at, stripe_event_id, qty_event_at, qty_event_id FROM club_billing WHERE club_id = ${club}`,
        sql`INSERT INTO club_billing AS b (club_id, status, ends_on, qty_premium, qty_unlimited, collection, stripe_customer, stripe_subscription,
                                           stripe_event_at, stripe_event_id, qty_event_at, qty_event_id, paid_at)
            VALUES (${club}, coalesce(${status}::text, 'basic'), ${ends}::date, coalesce(${qp}::int, 0), coalesce(${qu}::int, 0),
                    CASE WHEN ${qp}::int IS NULL THEN NULL ELSE ${c.collection}::text END, ${c.customer}::text, ${c.subscription}::text,
                    ${at}::bigint, ${id}::text,
                    CASE WHEN ${qp}::int IS NULL THEN NULL ELSE ${at}::bigint END, CASE WHEN ${qp}::int IS NULL THEN NULL ELSE ${id}::text END,
                    CASE WHEN ${paid}::boolean THEN now() END)
            ON CONFLICT (club_id) DO UPDATE SET
              status = CASE WHEN (b.stripe_event_at IS NULL OR (b.stripe_event_at, coalesce(b.stripe_event_id, '')) <= (${at}::bigint, ${id}::text)) THEN coalesce(${status}::text, b.status) ELSE b.status END,
              ends_on = CASE WHEN (b.stripe_event_at IS NULL OR (b.stripe_event_at, coalesce(b.stripe_event_id, '')) <= (${at}::bigint, ${id}::text)) AND ${status}::text IS NOT NULL THEN ${ends}::date ELSE b.ends_on END,
              stripe_customer = CASE WHEN (b.stripe_event_at IS NULL OR (b.stripe_event_at, coalesce(b.stripe_event_id, '')) <= (${at}::bigint, ${id}::text)) THEN coalesce(EXCLUDED.stripe_customer, b.stripe_customer) ELSE b.stripe_customer END,
              stripe_subscription = CASE WHEN (b.stripe_event_at IS NULL OR (b.stripe_event_at, coalesce(b.stripe_event_id, '')) <= (${at}::bigint, ${id}::text)) THEN coalesce(EXCLUDED.stripe_subscription, b.stripe_subscription) ELSE b.stripe_subscription END,
              stripe_event_at = CASE WHEN (b.stripe_event_at IS NULL OR (b.stripe_event_at, coalesce(b.stripe_event_id, '')) <= (${at}::bigint, ${id}::text)) THEN ${at}::bigint ELSE b.stripe_event_at END,
              stripe_event_id = CASE WHEN (b.stripe_event_at IS NULL OR (b.stripe_event_at, coalesce(b.stripe_event_id, '')) <= (${at}::bigint, ${id}::text)) THEN ${id}::text ELSE b.stripe_event_id END,
              qty_premium = CASE WHEN (${qp}::int IS NOT NULL AND (b.qty_event_at IS NULL OR (b.qty_event_at, coalesce(b.qty_event_id, '')) <= (${at}::bigint, ${id}::text))) THEN ${qp}::int ELSE b.qty_premium END,
              qty_unlimited = CASE WHEN (${qp}::int IS NOT NULL AND (b.qty_event_at IS NULL OR (b.qty_event_at, coalesce(b.qty_event_id, '')) <= (${at}::bigint, ${id}::text))) THEN ${qu}::int ELSE b.qty_unlimited END,
              collection = CASE WHEN (${qp}::int IS NOT NULL AND (b.qty_event_at IS NULL OR (b.qty_event_at, coalesce(b.qty_event_id, '')) <= (${at}::bigint, ${id}::text))) THEN coalesce(${c.collection}::text, b.collection) ELSE b.collection END,
              qty_event_at = CASE WHEN (${qp}::int IS NOT NULL AND (b.qty_event_at IS NULL OR (b.qty_event_at, coalesce(b.qty_event_id, '')) <= (${at}::bigint, ${id}::text))) THEN ${at}::bigint ELSE b.qty_event_at END,
              qty_event_id = CASE WHEN (${qp}::int IS NOT NULL AND (b.qty_event_at IS NULL OR (b.qty_event_at, coalesce(b.qty_event_id, '')) <= (${at}::bigint, ${id}::text))) THEN ${id}::text ELSE b.qty_event_id END,
              paid_at = CASE WHEN ${paid}::boolean THEN coalesce(b.paid_at, now()) ELSE b.paid_at END,
              changed_at = now()
            WHERE (b.stripe_event_at IS NULL OR (b.stripe_event_at, coalesce(b.stripe_event_id, '')) <= (${at}::bigint, ${id}::text)) OR (${qp}::int IS NOT NULL AND (b.qty_event_at IS NULL OR (b.qty_event_at, coalesce(b.qty_event_id, '')) <= (${at}::bigint, ${id}::text))) OR (${paid}::boolean AND b.paid_at IS NULL)`,
        sql`DELETE FROM club_licences l USING (
              SELECT r.team_id FROM (
                SELECT x.team_id, x.tier, row_number() OVER (PARTITION BY x.tier ORDER BY x.assigned_at, x.team_id) AS n
                FROM club_licences x WHERE x.club_id = ${club}
              ) r JOIN club_billing b ON b.club_id = ${club}
              WHERE r.n > CASE WHEN r.tier = 'premium_unlimited' THEN b.qty_unlimited ELSE b.qty_premium END
            ) gone
            WHERE l.team_id = gone.team_id AND l.club_id = ${club}
            RETURNING l.team_id`,
      ]) as [unknown, { stripe_event_at: string | number | null; stripe_event_id: string | null; qty_event_at: string | number | null; qty_event_id: string | null }[], unknown, { team_id: string }[]];
      const w = was[0];
      const num = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));
      const applied = !w || notOlder({ at: num(w.stripe_event_at), id: w.stripe_event_id }, at, id)
        || (!!c.qty && notOlder({ at: num(w.qty_event_at), id: w.qty_event_id }, at, id));
      return { applied, dropped: dropped.map(r => r.team_id) };
    },
    async licences(club) {
      await init();
      return ((await sql`SELECT * FROM club_licences WHERE club_id = ${club} ORDER BY assigned_at, team_id`) as LicRow[]).map(toLicence);
    },
    async allLicences() {
      await init();
      return new Map(((await sql`SELECT * FROM club_licences`) as LicRow[]).map(r => [r.team_id, toLicence(r)]));
    },
    async licenceOf(team) {
      await init();
      const l = ((await sql`SELECT * FROM club_licences WHERE team_id = ${team}`) as LicRow[])[0];
      if (!l) return null;
      const lic = toLicence(l);
      return { club: lic.club, tier: lic.tier, replaced: lic.replaced, billing: await billing(lic.club) };
    },
    async assign(club, team, tier, by, replaced = null) {
      await init();
      // under the club's lock: the count is read after any other assignment has committed
      const [, inClub, running, rows] = await sql.transaction([
        lock(club),
        sql`SELECT 1 FROM teams WHERE id = ${team} AND club_id = ${club}`,
        sql`SELECT 1 WHERE EXISTS (SELECT 1 FROM club_billing cb WHERE cb.club_id = ${club} AND (cb.status = 'premium'
                OR (cb.status IN ('cancelled', 'past_due') AND cb.ends_on >= (now() AT TIME ZONE 'Europe/Stockholm')::date)))`,
        sql`INSERT INTO club_licences AS l (team_id, club_id, tier, assigned_by, replaced_subscription)
            SELECT ${team}, ${club}, ${tier}, ${by}, ${replaced}::text
            WHERE EXISTS (SELECT 1 FROM teams WHERE id = ${team} AND club_id = ${club})
              AND EXISTS (SELECT 1 FROM club_billing cb WHERE cb.club_id = ${club} AND (cb.status = 'premium'
                OR (cb.status IN ('cancelled', 'past_due') AND cb.ends_on >= (now() AT TIME ZONE 'Europe/Stockholm')::date)))
              AND (SELECT count(*) FROM club_licences WHERE club_id = ${club} AND tier = ${tier} AND team_id <> ${team})
                < coalesce((SELECT CASE WHEN ${tier} = 'premium_unlimited' THEN qty_unlimited ELSE qty_premium END FROM club_billing WHERE club_id = ${club}), 0)
            ON CONFLICT (team_id) DO UPDATE SET
              tier = EXCLUDED.tier,
              assigned_at = CASE WHEN l.tier = EXCLUDED.tier THEN l.assigned_at ELSE now() END,
              assigned_by = EXCLUDED.assigned_by,
              replaced_subscription = coalesce(EXCLUDED.replaced_subscription, l.replaced_subscription)
            WHERE l.club_id = EXCLUDED.club_id
            RETURNING team_id`,
      ]) as [unknown, unknown[], unknown[], unknown[]];
      return rows.length ? "ok" : !inClub.length ? "not-in-club" : !running.length ? "not-running" : "full";
    },
    async unassign(club, team) {
      await init();
      const [, rows] = await sql.transaction([lock(club), sql`DELETE FROM club_licences WHERE team_id = ${team} AND club_id = ${club} RETURNING team_id`]) as [unknown, unknown[]];
      return rows.length > 0;
    },
    async move(club, from, to, by, replaced = null) {
      await init();
      const [, inClub, taken, running, rows] = await sql.transaction([
        lock(club),
        sql`SELECT 1 FROM teams WHERE id = ${to} AND club_id = ${club}`,
        sql`SELECT 1 FROM club_licences WHERE team_id = ${to}`,
        sql`SELECT 1 WHERE EXISTS (SELECT 1 FROM club_billing cb WHERE cb.club_id = ${club} AND (cb.status = 'premium'
                OR (cb.status IN ('cancelled', 'past_due') AND cb.ends_on >= (now() AT TIME ZONE 'Europe/Stockholm')::date)))`,
        sql`UPDATE club_licences SET team_id = ${to}, assigned_by = ${by}, replaced_subscription = ${replaced}::text
            WHERE team_id = ${from} AND club_id = ${club}
              AND EXISTS (SELECT 1 FROM teams WHERE id = ${to} AND club_id = ${club})
              AND NOT EXISTS (SELECT 1 FROM club_licences WHERE team_id = ${to})
              AND EXISTS (SELECT 1 FROM club_billing cb WHERE cb.club_id = ${club} AND (cb.status = 'premium'
                OR (cb.status IN ('cancelled', 'past_due') AND cb.ends_on >= (now() AT TIME ZONE 'Europe/Stockholm')::date)))
            RETURNING team_id`,
      ]) as [unknown, unknown[], unknown[], unknown[], unknown[]];
      return rows.length ? "ok" : !inClub.length ? "not-in-club" : taken.length ? "taken" : !running.length ? "not-running" : "missing";
    },
  };
}

/** A new store (tests: a second instance runs its init again). */
export const clubStore = (url = process.env.DATABASE_URL): ClubStore => (url ? neonStore(url) : fileStore());
let chosen: ClubStore | null = null;
export const clubs = () => (chosen ??= clubStore());
