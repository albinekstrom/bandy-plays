/* Trial requests from /demo/skaffa: who wants a trial of Lovtac. Kept until deleted on request.
   Neon when DATABASE_URL is set, otherwise .data/leads.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { LEAD_MAX } from "./leads-limits";
import { readJson, writeJson, locked } from "./jsonfile";

export type Lead = {
  id: string; name: string; club: string; team: string; email: string;
  phone: string | null; message: string | null; locale: string;
  createdAt: string; handledAt: string | null;
};
export type LeadInput = Pick<Lead, "name" | "club" | "team" | "email" | "phone" | "message" | "locale">;

export { LEAD_MAX };
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const PHONE_RE = /^[0-9+()\-\s]{5,30}$/;

export type LeadField = "name" | "club" | "team" | "email" | "phone" | "message";

/** Trim and check a submitted form. Returns the clean input, or the first field that is wrong. */
export function validateLead(raw: Record<string, unknown>, locale: string): { ok: true; lead: LeadInput } | { ok: false; field: LeadField } {
  const s = (k: string) => String(raw[k] ?? "").replace(/\s+/g, " ").trim();
  const name = s("name"), club = s("club"), team = s("team"), email = s("email"), phone = s("phone");
  const message = String(raw.message ?? "").trim();
  if (!name || name.length > LEAD_MAX.name) return { ok: false, field: "name" };
  if (!club || club.length > LEAD_MAX.club) return { ok: false, field: "club" };
  if (!team || team.length > LEAD_MAX.team) return { ok: false, field: "team" };
  if (!EMAIL_RE.test(email) || email.length > LEAD_MAX.email) return { ok: false, field: "email" };
  if (phone && !PHONE_RE.test(phone)) return { ok: false, field: "phone" };
  if (message.length > LEAD_MAX.message) return { ok: false, field: "message" };
  return { ok: true, lead: { name, club, team, email, phone: phone || null, message: message || null, locale: locale === "en" ? "en" : "sv" } };
}

interface LeadStore {
  add(input: LeadInput): Promise<Lead>;
  /** Newest first. */
  list(): Promise<Lead[]>;
  markHandled(id: string): Promise<void>;
}

const FILE = join(process.cwd(), ".data", "leads.json");
const readAll = () => readJson<Lead[]>(FILE, []);

const fileStore: LeadStore = {
  add(input) {
    return locked(FILE, async () => {
      const lead: Lead = { id: randomUUID(), ...input, createdAt: new Date().toISOString(), handledAt: null };
      await writeJson(FILE, [...(await readAll()), lead]);
      return lead;
    });
  },
  async list() { return (await readAll()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); },
  markHandled(id) {
    return locked(FILE, async () => {
      const all = await readAll();
      const l = all.find(x => x.id === id);
      if (!l || l.handledAt) return;
      l.handledAt = new Date().toISOString();
      await writeJson(FILE, all);
    });
  },
};

type Row = {
  id: string; name: string; club: string; team: string; email: string; phone: string | null;
  message: string | null; locale: string; created_at: string | Date; handled_at: string | Date | null;
};
const toLead = (r: Row): Lead => ({
  id: r.id, name: r.name, club: r.club, team: r.team, email: r.email, phone: r.phone, message: r.message, locale: r.locale,
  createdAt: new Date(r.created_at).toISOString(), handledAt: r.handled_at ? new Date(r.handled_at).toISOString() : null,
});

function neonStore(url: string): LeadStore {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // a new table only: nothing existing changes
  const init = () => (ready ??= sql`
    CREATE TABLE IF NOT EXISTS leads (
      id text PRIMARY KEY,
      name text NOT NULL,
      club text NOT NULL,
      team text NOT NULL,
      email text NOT NULL,
      phone text,
      message text,
      locale text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      handled_at timestamptz
    )`.catch(e => { ready = null; throw e; }));
  return {
    async add(i) {
      await init();
      const rows = (await sql`
        INSERT INTO leads (id, name, club, team, email, phone, message, locale)
        VALUES (${randomUUID()}, ${i.name}, ${i.club}, ${i.team}, ${i.email}, ${i.phone}, ${i.message}, ${i.locale})
        RETURNING *`) as Row[];
      return toLead(rows[0]);
    },
    async list() {
      await init();
      return ((await sql`SELECT * FROM leads ORDER BY created_at DESC`) as Row[]).map(toLead);
    },
    async markHandled(id) {
      await init();
      await sql`UPDATE leads SET handled_at = now() WHERE id = ${id} AND handled_at IS NULL`;
    },
  };
}

let chosen: LeadStore | null = null;
export function leads(): LeadStore {
  return (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
}
