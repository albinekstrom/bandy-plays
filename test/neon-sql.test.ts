import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as nodeModule from "node:module";

/* The Neon (Postgres) code paths of the team model (users.ts, store.ts, invites.ts,
   comments.ts) against real SQL: @neondatabase/serverless is swapped for PGlite
   (test/support/neon-pglite.mjs). It starts from the schema and rows production has
   from before teams, so it also checks that the first init changes nothing existing.
   PGlite is one connection: concurrent cold starts are covered by the advisory lock and
   ON CONFLICT in the SQL, not by this test. */
const SHIM = new URL("./support/neon-pglite.mjs", import.meta.url).href;
// module.registerHooks (Node 22.15+; sync, so it also covers the require() tsx uses); not in @types/node 20
type Resolve = (spec: string, ctx: unknown, next: (spec: string, ctx: unknown) => unknown) => unknown;
const { registerHooks } = nodeModule as unknown as { registerHooks(h: { resolve: Resolve }): void };
registerHooks({
  resolve: (spec, ctx, next) => spec === "@neondatabase/serverless" ? { url: SHIM, shortCircuit: true } : next(spec, ctx),
});
process.env.DATABASE_URL = "postgres://pglite/test"; // never contacted: the shim answers
process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
delete process.env.APP_PASSWORD;

type Pg = { exec(s: string): Promise<unknown>; query(s: string, p?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
let pg: Pg;
let users: typeof import("../src/lib/users");
let teams: typeof import("../src/lib/teams");
let auth: typeof import("../src/lib/auth");
let lib: typeof import("../src/lib/store");
let invites: typeof import("../src/lib/invites");
let comments: typeof import("../src/lib/comments");
let newPlayData: typeof import("../src/lib/play").newPlayData;
let u: import("../src/lib/users").UserStore;
let F: string;
let B: string;

const OLD_PLAY = "11111111-1111-4111-8111-111111111111";
const OLD_INVITE = "gammal-inbjudan-1234567890";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const one = async (q: string) => (await pg.query(q)).rows[0];
let before0: string;
const snapshot = async () => JSON.stringify([
  (await pg.query("SELECT id, name, data, updated_at, revision, tags, share_token FROM plays ORDER BY id")).rows,
  (await pg.query("SELECT * FROM settings ORDER BY key")).rows,
  (await pg.query("SELECT name, hash, role, session_version FROM users ORDER BY name")).rows,
]);

before(async () => {
  ({ pg } = (await import(SHIM)) as { pg: Pg });
  // production as it is before teams (as the code on main creates it)
  await pg.exec(`
    CREATE TABLE users (name text PRIMARY KEY, hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      role text NOT NULL DEFAULT 'player', session_version integer NOT NULL DEFAULT 0);
    CREATE TABLE settings (key text PRIMARY KEY, value text NOT NULL);
    CREATE TABLE plays (id uuid PRIMARY KEY, name text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
      share_token text, tags text[] NOT NULL DEFAULT '{}', revision integer NOT NULL DEFAULT 0);
    CREATE UNIQUE INDEX plays_share_token ON plays (share_token);
    CREATE TABLE invites (id uuid PRIMARY KEY, token_hash text NOT NULL UNIQUE, created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, used_at timestamptz, used_by text);
    CREATE TABLE comments (id uuid PRIMARY KEY, play_id uuid NOT NULL, step integer, line text, author text NOT NULL,
      account text NOT NULL, body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO users (name, hash, role, session_version) VALUES
      ('daniel', 'h', 'admin', 0), ('erik', 'h', 'player', 0), ('laget', 'h', 'team', 3), ('olof', 'h', 'operator', 0);
    INSERT INTO settings VALUES ('team_name', 'Gamla Namnet'), ('team_link', '${"L".repeat(24)}'),
      ('team_plays', '["${OLD_PLAY}"]'), ('lineup', '{"players":[]}'), ('team_code', 'x');
    INSERT INTO plays (id, name, data, updated_at, revision, tags) VALUES
      ('${OLD_PLAY}', 'Gammalt spel', '{"pieces":[],"steps":[{"id":"s1","arrows":[]}],"future":7}', '2026-01-01T00:00:00Z', 5, '{hörna}');
    INSERT INTO invites (id, token_hash, created_by, expires_at) VALUES
      ('22222222-2222-4222-8222-222222222222', '${sha(OLD_INVITE)}', 'daniel', now() + interval '1 day');
    INSERT INTO comments (id, play_id, author, account, body) VALUES
      ('33333333-3333-4333-8333-333333333333', '${OLD_PLAY}', 'ANNA', 'laget', 'hej');
  `);
  before0 = await snapshot();
  users = await import("../src/lib/users");
  teams = await import("../src/lib/teams");
  auth = await import("../src/lib/auth");
  lib = await import("../src/lib/store");
  invites = await import("../src/lib/invites");
  comments = await import("../src/lib/comments");
  ({ newPlayData } = await import("../src/lib/play"));
  F = teams.FIRST_TEAM;
  u = await users.usersReady(); // creates the tables and runs the first-team migration
});

const me = (name: string, role: import("../src/lib/users").Role, team: string) => ({ name, role, team });

test("pg: the first init makes one club, one team and the coaches' memberships; again changes nothing", async () => {
  await Promise.all([u.migrateTeams(), u.migrateTeams()]);
  await u.migrateTeams();
  assert.equal((await one("SELECT count(*)::int AS n FROM teams")).n, 1);
  assert.equal((await one("SELECT count(*)::int AS n FROM clubs")).n, 1);
  assert.deepEqual((await pg.query("SELECT name, team_id, role FROM memberships ORDER BY name")).rows,
    [{ name: "daniel", team_id: F, role: "admin" }, { name: "erik", team_id: F, role: "player" }]);
  const t = await u.team(F);
  assert.deepEqual([t?.name, t?.clubId], ["Gamla Namnet", teams.FIRST_CLUB]);
  assert.equal(await u.teamOf("laget"), F);
  assert.equal(await u.teamOf("olof"), null);
  assert.deepEqual(await u.teamAccount(F), { name: "laget", version: 3 });
  assert.equal(await u.teamByLink("L".repeat(24)), F);
  assert.deepEqual(await u.teamPlays(F), [OLD_PLAY]);
  assert.equal(await u.lineup(F), '{"players":[]}');
});

test("pg: migrating and reading change no existing row; an old tab's save stays in its team", async () => {
  const first = lib.store(F);
  assert.equal((await first.get(OLD_PLAY))?.name, "Gammalt spel");
  assert.equal((await first.list()).length, 1);
  assert.equal(await invites.invites().valid(OLD_INVITE), F);
  assert.deepEqual(await comments.comments().counts([OLD_PLAY]), { [OLD_PLAY]: 1 });
  assert.equal(await snapshot(), before0);
  assert.equal((await one("SELECT team_id FROM plays")).team_id, null);
  const saved = await first.update(OLD_PLAY, "Sparat", newPlayData());
  assert.ok(saved && saved !== "conflict");
  assert.deepEqual(await one("SELECT team_id, revision, data->>'future' AS f FROM plays"), { team_id: null, revision: 6, f: "7" });
  assert.equal(await first.update(OLD_PLAY, "x", newPlayData(), 5), "conflict");
});

test("pg: a coach account made by an older deployment after the migration joins the first team at its first request", async () => {
  await pg.exec("INSERT INTO users (name, hash, role, session_version) VALUES ('gunnar', 'h', 'admin', 0)"); // as old code does
  assert.equal(await u.teamOf("gunnar"), null);
  assert.deepEqual(await auth.sessionUser({ name: "gunnar", version: 0 }, u), { name: "gunnar", role: "admin", team: F });
  assert.equal((await u.remove("gunnar", { version: 0, role: "admin" })).ok, true);
});

test("pg: a membership left by an account old code removed never reaches a new account with that name", async () => {
  // old code deletes only the users row
  await u.add("hugo", "h", "admin", F);
  await pg.exec("DELETE FROM users WHERE name = 'hugo'");
  assert.equal((await one("SELECT count(*)::int AS n FROM memberships WHERE name = 'hugo'")).n, 1);
  assert.ok(await u.add("hugo", "h", "admin")); // a new account, no team
  assert.equal(await u.teamOf("hugo"), null);
  assert.equal((await one("SELECT count(*)::int AS n FROM memberships WHERE name = 'hugo'")).n, 0);
  await pg.exec("DELETE FROM users WHERE name = 'hugo'");
  // migrateTeams drops such leftovers too, and only those
  await pg.exec(`INSERT INTO memberships (name, team_id, role) VALUES ('nobody', '${F}', 'admin')`);
  await u.migrateTeams();
  assert.equal((await one("SELECT count(*)::int AS n FROM memberships WHERE name = 'nobody'")).n, 0);
  assert.deepEqual((await pg.query("SELECT name FROM memberships ORDER BY name")).rows.map(r => r.name), ["daniel", "erik"]);
});

test("pg: a second team; a taken name joins nothing; teamless accounts stay out of the first team", async () => {
  const club = await u.createClub("Annat BK", "SE");
  B = (await u.createTeam({ name: "Annat BK P12", clubId: club })).id;
  assert.ok(await u.add("bo", "h", "admin", B));
  assert.equal(await u.add("daniel", "x", "admin", B), null);
  assert.deepEqual(await u.members(B), [{ name: "bo", role: "admin" }]);
  assert.equal(await u.teamOf("bo"), B);
  const v = (await u.add("ulla", "h", "admin"))!;
  assert.equal(await auth.sessionUser({ name: "ulla", version: v }, u), null);
  assert.equal(await u.teamOf("ulla"), null);
});

test("pg: two teams can't list, read, save, tag, share or remove each other's plays", async () => {
  const first = lib.store(F), b = lib.store(B);
  const pb = await b.create("B:s spel", newPlayData(), ["b"]);
  assert.equal((await one(`SELECT team_id FROM plays WHERE id = '${pb.id}'`)).team_id, B);
  assert.deepEqual((await b.list()).map(p => p.id), [pb.id]);
  assert.equal(await b.get(OLD_PLAY), null);
  assert.equal(await b.has(OLD_PLAY), false);
  assert.equal(await b.update(OLD_PLAY, "kapad", newPlayData(), 6), null);
  assert.equal(await b.update(OLD_PLAY, "kapad", newPlayData()), null);
  assert.equal(await b.setTags(OLD_PLAY, ["x"]), false);
  await b.share(OLD_PLAY, "t".repeat(24));
  assert.equal(await b.remove(OLD_PLAY), false);
  assert.equal((await first.get(OLD_PLAY))?.name, "Sparat");
  assert.equal((await first.get(OLD_PLAY))?.shareToken, null);
  assert.equal(await first.get(pb.id), null);
  await b.share(pb.id, "s".repeat(24));
  assert.equal((await lib.sharedPlay("s".repeat(24)))?.team, B);
  assert.equal(await lib.sharedPlay("t".repeat(24)), null);
  // canSee
  assert.equal(await auth.canSee(me("bo", "admin", B), OLD_PLAY), false);
  assert.equal(await auth.canSee(me("bo", "admin", B), pb.id), true);
  assert.equal(await auth.canSee(me("daniel", "admin", F), pb.id), false);
  await u.setTeamPlays(B, [pb.id, OLD_PLAY]);
  assert.equal(await auth.canSee(me("lagb", "team", B), OLD_PLAY), false);
  assert.equal(await auth.canSee(me("laget", "team", F), OLD_PLAY), true);
  assert.deepEqual(await u.teamPlays(F), [OLD_PLAY]);
});

test("pg: settings, team accounts, comments and invites per team", async () => {
  await u.setTeamName(B, "Annat BK F14");
  await u.setLineup(B, '{"players":[{"id":"p1"}]}');
  assert.equal(await u.teamName(B), "Annat BK F14");
  assert.equal(await u.lineup(F), '{"players":[]}');
  await u.setTeamName(F, "Surte BK Vildkatterna");
  assert.equal(await u.teamName(F), "Surte BK Vildkatterna");
  assert.equal((await one("SELECT value FROM settings WHERE key = 'team_name'")).value, "Surte BK Vildkatterna");
  const lag = teams.newTeamAccountName();
  const v = (await u.add(lag, "h", "team", B))!;
  await u.setTeamLink(B, "B".repeat(24));
  assert.deepEqual(await u.teamAccount(B), { name: lag, version: v });
  assert.equal(await u.teamByLink("B".repeat(24)), B);
  assert.equal(await u.teamByLink("L".repeat(24)), F);
  assert.deepEqual(await auth.sessionUser({ name: lag, version: v }, u), { name: lag, role: "team", team: B });
  const pb = (await lib.store(B).list())[0];
  const c = await comments.comments().add({ playId: pb.id, step: null, line: null, author: "X", account: lag, body: "b", byTeam: true });
  assert.equal(c.byTeam, true);
  assert.deepEqual(await comments.comments().counts([OLD_PLAY]), { [OLD_PLAY]: 1 });
  await u.setTeamLink(B, null);
  assert.equal((await u.remove(lag, { version: v, role: "team" })).ok, true);
  assert.equal(await u.teamAccount(B), null);
  const inv = invites.invites();
  const made = await inv.create("bo", B);
  assert.equal(await inv.valid(made.token), B);
  assert.equal((await inv.pending(F)).length, 1); // the old one only
  await inv.withdraw(made.id, F);
  assert.equal(await inv.valid(made.token), B);
  assert.deepEqual(await inv.use(made.token, "cia"), { id: made.id, team: B });
  assert.ok(await u.add("cia", "h", "admin", B));
});

test("pg: the last admin of a team stays; a removed account's memberships go with it", async () => {
  const d = (await u.account("daniel"))!;
  assert.deepEqual(await u.remove("daniel", { version: d.version, role: "admin" }), { ok: false, why: "last-admin" });
  assert.deepEqual(await u.setRole("daniel", "player"), { ok: false, why: "last-admin" });
  const bo = (await u.account("bo"))!;
  assert.equal((await u.remove("bo", { version: bo.version, role: "admin" })).ok, true);
  assert.equal((await one("SELECT count(*)::int AS n FROM memberships WHERE name = 'bo'")).n, 0);
  const cia = (await u.account("cia"))!;
  assert.deepEqual(await u.remove("cia", { version: cia.version, role: "admin" }), { ok: false, why: "last-admin" });
  const ul = (await u.account("ulla"))!; // in no team: another admin anywhere is enough
  assert.equal((await u.remove("ulla", { version: ul.version, role: "admin" })).ok, true);
});
