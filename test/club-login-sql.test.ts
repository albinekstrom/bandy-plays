import { test, before } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { clubLoginCases, PASS, type Ctx } from "./support/club-login-cases";

/* The club login's SQL (users.ts: display names, findCoach, addCoach, setDisplayName) against
   PGlite, as in neon-sql.test.ts. It starts from the accounts production has before display
   names, and checks that the new columns and index change no existing row. */
const SHIM = new URL("./support/neon-pglite.mjs", import.meta.url).href;
type Resolve = (spec: string, ctx: unknown, next: (spec: string, ctx: unknown) => unknown) => unknown;
const { registerHooks } = nodeModule as unknown as { registerHooks(h: { resolve: Resolve }): void };
registerHooks({
  resolve: (spec, ctx, next) => spec === "@neondatabase/serverless" ? { url: SHIM, shortCircuit: true } : next(spec, ctx),
});
process.env.DATABASE_URL = "postgres://pglite/test"; // never contacted: the shim answers
process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
delete process.env.APP_PASSWORD;
delete process.env.SUPER_ADMIN;

type Pg = { exec(s: string): Promise<unknown>; query(s: string, p?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
let pg: Pg;
let ctx: Ctx;
let before0: string;
const rows = async () => JSON.stringify((await pg.query("SELECT name, hash, role, session_version, email FROM users ORDER BY name")).rows);

before(async () => {
  ({ pg } = (await import(SHIM)) as { pg: Pg });
  const users = await import("../src/lib/users");
  const hash = await users.hashPassword(PASS);
  // production as it is now (after teams): the users table without the new columns
  await pg.exec(`
    CREATE TABLE users (name text PRIMARY KEY, hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      role text NOT NULL DEFAULT 'player', session_version integer NOT NULL DEFAULT 0, email text, email_confirmed_at timestamptz);
    INSERT INTO users (name, hash, role, session_version) VALUES
      ('daniel', '${hash}', 'admin', 0), ('erik', '${hash}', 'player', 0), ('laget', '${hash}', 'team', 3), ('olof', '${hash}', 'operator', 0);
  `);
  ctx = {
    users, u: await users.usersReady(), // the tables, the first team and its memberships
    auth: await import("../src/lib/auth"), cl: await import("../src/lib/clubLogin"),
    names: await import("../src/lib/coachNames"), teams: await import("../src/lib/teams"),
  };
  before0 = await rows();
});

test("pg: the display-name columns and index come on first use and change no existing row", async () => {
  await ctx.u.displayNames(["daniel"]);
  await ctx.u.loginClubs();
  assert.equal(await rows(), before0);
  const cols = (await pg.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'users' AND column_name IN ('display_name', 'display_key', 'club_id') ORDER BY 1")).rows;
  assert.deepEqual(cols.map(c => c.column_name), ["club_id", "display_key", "display_name"]);
  assert.deepEqual((await pg.query("SELECT count(*)::int AS n FROM users WHERE display_name IS NOT NULL OR display_key IS NOT NULL OR club_id IS NOT NULL")).rows[0], { n: 0 });
  assert.ok((await pg.query("SELECT 1 FROM pg_indexes WHERE indexname = 'users_club_display'")).rows.length);
});

clubLoginCases(() => ctx, "pg");

test("pg: a new coach carries his club; only his own row changes when he renames", async () => {
  const r = (await pg.query("SELECT name, display_name, display_key, club_id FROM users WHERE name IN ('albinekstrom', 'albinekstromb', 'daniel', 'erik') ORDER BY name")).rows;
  assert.deepEqual(r.map(x => [x.name, x.display_name, x.club_id === ctx.teams.FIRST_CLUB]), [
    ["albinekstrom", "albin ekström", true], ["albinekstromb", "Albin Ekström", false], ["daniel", "Daniel Andersson", true], ["erik", null, false],
  ]);
  // the index is a backstop: two rows of one club with one key can't exist
  await assert.rejects(pg.exec(`UPDATE users SET display_key = 'albin ekström', club_id = '${ctx.teams.FIRST_CLUB}' WHERE name = 'erik'`));
});
