/* A coach's yes to news mail from Lovtac: when, and the exact wording he ticked. Two new
   nullable columns on `users` (file store: two fields on the record), kept apart from
   users.ts like accountflags.ts. Set when the box is ticked (the address dialog on the home
   page, the invite, Inställningar), cleared when it is unticked (Inställningar), never ticked
   in advance. Never on the team account or the operator. Nothing is mailed yet: only the
   consent is kept.
   Neon when DATABASE_URL is set, otherwise .data/users.json (dev only). */
import "server-only";
import { neon } from "@neondatabase/serverless";
import { join } from "node:path";
import { readJson, writeJson, locked } from "./jsonfile";
import { usersReady, OPERATOR, type Role } from "./users";

export type Consent = { at: string; text: string };

export interface Marketing {
  /** His yes, or null. */
  consent(name: string): Promise<Consent | null>;
  /** Yes, to `text` (the wording he was shown), or no (null). A yes already given keeps its
      time and wording. false: no such account, or the team account or operator. */
  set(name: string, text: string | null): Promise<boolean>;
  /** How many coaches (admin or player accounts) have said yes. */
  count(): Promise<number>;
}

const COACH = (role: Role | undefined) => role === "admin" || role === "player" || role === undefined; // no role: an old player record

/* ---------- file store: the same file and lock as users.ts; other fields are kept ---------- */
const FILE = join(process.cwd(), ".data", "users.json");
type Rec = { name: string; role?: Role; marketingAt?: string; marketingText?: string };

const fileStore: Marketing = {
  async consent(name) {
    const u = (await readJson<Rec[]>(FILE, [])).find(x => x.name === name);
    return u?.marketingAt && u.marketingText != null ? { at: u.marketingAt, text: u.marketingText } : null;
  },
  set(name, text) {
    return locked(FILE, async () => {
      const all = await readJson<Rec[]>(FILE, []);
      const u = all.find(x => x.name === name);
      if (!u || u.role === "team" || u.role === OPERATOR) return false;
      if (text === null) { delete u.marketingAt; delete u.marketingText; }
      else if (!u.marketingAt) { u.marketingAt = new Date().toISOString(); u.marketingText = text; }
      await writeJson(FILE, all);
      return true;
    });
  },
  async count() { return (await readJson<Rec[]>(FILE, [])).filter(u => u.marketingAt && COACH(u.role)).length; },
};

// serialises init() across concurrent cold starts (users.ts 7_331_001-3, plans.ts 7_331_004,
// accountflags.ts 7_331_005, billing.ts 7_331_006)
const INIT_LOCK = 7_331_007;

function neonStore(url: string): Marketing {
  const sql = neon(url);
  let ready: Promise<unknown> | null = null;
  // two new nullable columns on users (after users.ts has made the table); no row is written
  const init = () => (ready ??= (async () => {
    await usersReady();
    await sql.transaction([
      sql`SELECT pg_advisory_xact_lock(${INIT_LOCK})`,
      sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS marketing_consent_at timestamptz`,
      sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS marketing_consent_text text`,
    ]);
  })().catch(e => { ready = null; throw e; }));
  return {
    async consent(name) {
      await init();
      const r = ((await sql`SELECT marketing_consent_at AS at, marketing_consent_text AS text FROM users
        WHERE name = ${name} AND marketing_consent_at IS NOT NULL`) as { at: string | Date; text: string | null }[])[0];
      return r ? { at: new Date(r.at).toISOString(), text: r.text ?? "" } : null;
    },
    async set(name, text) {
      await init();
      // a yes keeps the time and wording of the first one (the SET reads the old values)
      const rows = (text === null
        ? await sql`UPDATE users SET marketing_consent_at = NULL, marketing_consent_text = NULL
            WHERE name = ${name} AND role NOT IN ('team', 'operator') RETURNING name`
        : await sql`UPDATE users SET marketing_consent_at = COALESCE(marketing_consent_at, now()),
              marketing_consent_text = CASE WHEN marketing_consent_at IS NULL THEN ${text} ELSE marketing_consent_text END
            WHERE name = ${name} AND role NOT IN ('team', 'operator') RETURNING name`) as unknown[];
      return rows.length > 0;
    },
    async count() {
      await init();
      return Number(((await sql`SELECT count(*)::int AS n FROM users
        WHERE marketing_consent_at IS NOT NULL AND role IN ('admin', 'player')`) as { n: number }[])[0].n);
    },
  };
}

let chosen: Marketing | null = null;
export const marketing = () => (chosen ??= process.env.DATABASE_URL ? neonStore(process.env.DATABASE_URL) : fileStore);
