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

/* ---------- /platform: team status, account flags, overviews, the log ---------- */

test("pg: the first team gets Fri premium once (any number of inits); a later status is never overwritten", async () => {
  const plansLib = await import("../src/lib/plans");
  const access = await import("../src/lib/access");
  assert.deepEqual(await access.teamPlan(F), { status: "gift", ends: null });
  assert.equal(await access.hasPremium(F), true);
  await Promise.all([plansLib.planStore().get(F), plansLib.planStore().get(F)]); // two more inits
  assert.equal((await one(`SELECT count(*)::int AS n FROM team_status_history WHERE team_id = '${F}'`)).n, 1);
  assert.deepEqual(await one(`SELECT status, ends_on, changed_by FROM team_status WHERE team_id = '${F}'`), { status: "gift", ends_on: null, changed_by: "system" });
  await plansLib.plans().set(F, { status: "trial", ends: "2030-01-01" }, "olof", "trial");
  await plansLib.planStore().all(); // another init
  assert.deepEqual(await access.teamPlan(F), { status: "trial", ends: "2030-01-01" });
  await plansLib.plans().set(F, { status: "gift", ends: null }, "olof", "gift");
  assert.deepEqual((await plansLib.plans().history(F)).map(h => [h.status, h.ends, h.reason]),
    [["gift", null, "gift"], ["trial", "2030-01-01", "trial"], ["gift", null, "first-team"]]);
  // B has no row: Gratis
  assert.equal(await plansLib.plans().get(B), null);
  assert.deepEqual(await access.teamPlan(B), access.DEFAULT_PLAN);
  assert.equal(await access.hasPremium(B), false);
});

test("pg: rows from the first version of team_status (no Stripe columns, old ids) read sensibly", async () => {
  const plansLib = await import("../src/lib/plans");
  const access = await import("../src/lib/access");
  // a database where the first version ran: the table without the Stripe columns, its ids
  await pg.exec(`
    CREATE TABLE old_status AS SELECT team_id, status, ends_on, changed_at, changed_by FROM team_status;
    DROP TABLE team_status;
    CREATE TABLE team_status (team_id text PRIMARY KEY, status text NOT NULL, ends_on date, changed_at timestamptz NOT NULL DEFAULT now(), changed_by text);
    INSERT INTO team_status SELECT * FROM old_status WHERE team_id <> '${F}';
    INSERT INTO team_status (team_id, status, changed_by) VALUES ('${F}', 'free', 'system'), ('old-paid', 'paid', 'olof'), ('old-ended', 'ended', 'olof');
    INSERT INTO team_status (team_id, status, ends_on, changed_by) VALUES ('old-due', 'due', '2099-01-01', 'olof');
    DROP TABLE old_status;`);
  const S = plansLib.planStore(); // a cold start: its init adds the columns, writes nothing else
  assert.deepEqual(await S.get(F), { ...(await S.get(F))!, status: "free", ends: null, stripe: { customer: null, subscription: null, eventAt: null, eventId: null } });
  assert.deepEqual(await access.teamPlan(F), { status: "gift", ends: null }); // the old "free": Fri premium, for good
  const today = access.todayIn();
  const of = async (team: string) => access.premiumOf((await S.get(team))!, today);
  assert.deepEqual([(await of("old-paid")).status, (await of("old-paid")).premium], ["gift", true]);
  assert.deepEqual([(await of("old-ended")).status, (await of("old-ended")).premium], ["basic", false]);
  assert.deepEqual([(await of("old-due")).status, (await of("old-due")).premium], ["past_due", true]);
  assert.equal((await one(`SELECT count(*)::int AS n FROM team_status_history WHERE team_id = '${F}'`)).n, 3); // no new first-team row
  await pg.exec(`DELETE FROM team_status WHERE team_id LIKE 'old-%'`); // (test rows only)
});

test("pg: a status and its history are one transaction; notes are kept", async () => {
  const P = (await import("../src/lib/plans")).plans();
  // the history insert fails: the status stays as it was
  await pg.exec("ALTER TABLE team_status_history ADD CONSTRAINT no_boom CHECK (reason <> 'boom')");
  await assert.rejects(P.set(B, { status: "basic", ends: null }, "olof", "boom"));
  await pg.exec("ALTER TABLE team_status_history DROP CONSTRAINT no_boom");
  assert.equal(await P.get(B), null);
  await P.set(B, { status: "trial", ends: "2027-01-31" }, "olof", "trial");
  assert.deepEqual(await one(`SELECT status, ends_on::text AS ends FROM team_status WHERE team_id = '${B}'`), { status: "trial", ends: "2027-01-31" });
  assert.equal((await one(`SELECT count(*)::int AS n FROM team_status_history WHERE team_id = '${B}'`)).n, 1);
  await P.addNote(B, "olof", "Ringer i januari");
  await P.addNote(B, "olof", "Svar: ja");
  assert.deepEqual((await P.notes(B)).map(n => n.body), ["Svar: ja", "Ringer i januari"]);
  assert.deepEqual(await P.notes(F), []);
});

test("pg: Stripe: ids and status in one statement, never an older event over a newer one; events claimed once", async () => {
  const P = (await import("../src/lib/plans")).plans();
  const hist = async () => (await pg.query(`SELECT status, reason, changed_by FROM team_status_history WHERE team_id = '${B}' ORDER BY id`)).rows;
  const n0 = (await hist()).length;
  const ch = (eventAt: number, eventId: string, o: Partial<import("../src/lib/plans").StripeChange>) =>
    ({ tier: null, plan: null, customer: null, subscription: null, reason: "x", ...o, eventAt, eventId });
  // checkout: premium and the ids, with a history row by "stripe"
  assert.equal(await P.applyStripe(B, ch(100, "evt_100", { plan: { status: "premium", ends: null }, customer: "cus_B", subscription: "sub_B", reason: "checkout.session.completed" })), true);
  assert.deepEqual(await one(`SELECT status, ends_on, changed_by, stripe_customer, stripe_subscription, stripe_event_at::int AS at, stripe_event_id FROM team_status WHERE team_id = '${B}'`),
    { status: "premium", ends_on: null, changed_by: "stripe", stripe_customer: "cus_B", stripe_subscription: "sub_B", at: 100, stripe_event_id: "evt_100" });
  assert.deepEqual((await hist()).slice(n0), [{ status: "premium", reason: "checkout.session.completed", changed_by: "stripe" }]);
  // the same status again: the event moves on, no history row; ids that aren't given stay
  assert.equal(await P.applyStripe(B, ch(105, "evt_105b", { plan: { status: "premium", ends: null }, reason: "customer.subscription.created" })), true);
  assert.equal((await hist()).length, n0 + 1);
  assert.deepEqual((await P.get(B))!.stripe, { customer: "cus_B", subscription: "sub_B", eventAt: 105, eventId: "evt_105b" });
  // an older event: nothing at all
  assert.equal(await P.applyStripe(B, ch(90, "evt_090", { plan: { status: "basic", ends: null }, subscription: "sub_X", reason: "customer.subscription.deleted" })), false);
  assert.deepEqual([(await P.get(B))!.status, (await P.get(B))!.stripe.subscription], ["premium", "sub_B"]);
  assert.equal((await hist()).length, n0 + 1);
  // the same second: the event id breaks the tie, so the order of arrival doesn't decide
  assert.equal(await P.applyStripe(B, ch(105, "evt_105a", { plan: { status: "basic", ends: null }, reason: "customer.subscription.deleted" })), false);
  assert.equal((await P.get(B))!.status, "premium");
  assert.equal(await P.applyStripe(B, ch(105, "evt_105c", { plan: { status: "past_due", ends: "2026-12-11" }, reason: "invoice.payment_failed" })), true);
  assert.deepEqual(await one(`SELECT status, ends_on::text AS ends FROM team_status WHERE team_id = '${B}'`), { status: "past_due", ends: "2026-12-11" });
  // the same event again (a retry) changes nothing and writes no history
  const n1 = (await hist()).length;
  assert.equal(await P.applyStripe(B, ch(105, "evt_105c", { plan: { status: "past_due", ends: "2026-12-11" }, reason: "invoice.payment_failed" })), true);
  assert.equal((await hist()).length, n1);
  // a tier change alone is a change: written, with a history row that says the tier
  assert.equal(await P.applyStripe(B, ch(106, "evt_106", { tier: "premium_unlimited", reason: "customer.subscription.updated" })), true);
  assert.deepEqual(await one(`SELECT status, tier FROM team_status WHERE team_id = '${B}'`), { status: "past_due", tier: "premium_unlimited" });
  assert.deepEqual((await P.history(B))[0].tier, "premium_unlimited");
  // an event without a tier keeps it
  assert.equal(await P.applyStripe(B, ch(107, "evt_107", { plan: { status: "premium", ends: null }, reason: "invoice.paid" })), true);
  assert.equal((await P.get(B))!.tier, "premium_unlimited");
  // whether it changed is decided on the row the statement updates, not on an earlier read:
  // the row changes under it (another writer), and the history follows the row
  await pg.exec(`UPDATE team_status SET status = 'cancelled', ends_on = '2027-01-01' WHERE team_id = '${B}'`);
  const n2 = (await hist()).length;
  assert.equal(await P.applyStripe(B, ch(108, "evt_108", { plan: { status: "premium", ends: null }, reason: "customer.subscription.updated" })), true);
  assert.deepEqual((await hist()).slice(n2), [{ status: "premium", reason: "customer.subscription.updated", changed_by: "stripe" }]);
  // a team without a row gets one (ids only: Gratis, no history)
  const C = "team-c";
  assert.equal(await P.applyStripe(C, ch(1, "evt_c1", { customer: "cus_C", reason: "checkout.session.completed" })), true);
  assert.deepEqual([(await P.get(C))!.status, (await P.get(C))!.stripe.customer], ["basic", "cus_C"]);
  assert.equal((await P.history(C)).length, 0);
  // lookups: the subscription first, then the customer
  assert.equal(await P.teamOfStripe({ customer: null, subscription: "sub_B" }), B);
  assert.equal(await P.teamOfStripe({ customer: "cus_C", subscription: "sub_unknown" }), C);
  assert.equal(await P.teamOfStripe({ customer: "cus_none", subscription: null }), null);
  assert.equal(await P.teamOfStripe({ customer: null, subscription: null }), null);
  // linkCustomer: a new team gets a Gratis row with its customer; a stored customer is kept
  const D = "team-d";
  await P.linkCustomer(D, "cus_D");
  await P.linkCustomer(D, "cus_D2");
  assert.deepEqual([(await P.get(D))!.status, (await P.get(D))!.stripe.customer, (await P.history(D)).length], ["basic", "cus_D", 0]);
  await P.linkCustomer(B, "cus_other");
  assert.equal((await P.get(B))!.stripe.customer, "cus_B");
  // the operator's set() leaves the Stripe columns alone
  await P.set(B, { status: "gift", ends: null }, "olof", "gift");
  assert.deepEqual((await P.get(B))!.stripe, { customer: "cus_B", subscription: "sub_B", eventAt: 108, eventId: "evt_108" });
  assert.equal((await P.get(B))!.tier, "premium_unlimited");
  assert.equal((await P.history(B))[0].tier, "premium_unlimited");
  // events: claimed once; given back after a failure
  assert.equal(await P.claimEvent("evt_1", "invoice.paid"), true);
  assert.equal(await P.claimEvent("evt_1", "invoice.paid"), false);
  await P.releaseEvent("evt_1");
  assert.equal(await P.claimEvent("evt_1", "invoice.paid"), true);
  // a finished event is never claimed again, not even long after; a release doesn't undo it
  await P.finishEvent("evt_1");
  await pg.exec(`UPDATE stripe_events SET received_at = now() - interval '1 hour' WHERE id = 'evt_1'`);
  assert.equal(await P.claimEvent("evt_1", "invoice.paid"), false);
  await P.releaseEvent("evt_1");
  assert.equal(await P.claimEvent("evt_1", "invoice.paid"), false);
  // a claim that never finished (a killed function): taken again after CLAIM_STALE_S, not before
  assert.equal(await P.claimEvent("evt_2", "invoice.paid"), true);
  assert.equal(await P.claimEvent("evt_2", "invoice.paid"), false);
  await pg.exec(`UPDATE stripe_events SET received_at = now() - interval '61 seconds' WHERE id = 'evt_2'`);
  assert.equal(await P.claimEvent("evt_2", "invoice.paid"), true);
  assert.equal(await P.claimEvent("evt_2", "invoice.paid"), false);
  assert.equal((await one(`SELECT count(*)::int AS n FROM stripe_events`)).n, 2);
  await pg.exec(`DELETE FROM team_status WHERE team_id IN ('${C}', '${D}')`); // (test rows only)
});

test("pg: lock ends the sessions in the same statement; unlock; sign-ins recorded; never the operator", async () => {
  const flags = (await import("../src/lib/accountflags")).accountFlags();
  const v = (await u.account("daniel"))!.version;
  assert.deepEqual(await auth.sessionUser({ name: "daniel", version: v }, u), { name: "daniel", role: "admin", team: F });
  assert.equal(await flags.lock("daniel"), true);
  assert.equal(await flags.lock("daniel"), false); // already locked: no second bump
  assert.equal((await u.account("daniel"))!.version, v + 1);
  assert.equal(await flags.locked("daniel"), true);
  assert.equal(await auth.sessionUser({ name: "daniel", version: v }, u), null);
  assert.equal(await flags.unlock("daniel"), true);
  assert.equal(await flags.unlock("daniel"), false);
  assert.equal(await flags.locked("daniel"), false);
  assert.equal(await flags.lock("olof"), false);
  assert.equal(await flags.lock("nobody"), false);
  assert.equal((await flags.all()).get("daniel")?.lastLogin, null);
  await flags.touch("daniel");
  assert.ok((await flags.all()).get("daniel")?.lastLogin);
});

test("pg: news-mail consent: two new columns, no row written; the first yes kept; withdrawn; never team or operator", async () => {
  const rows = () => pg.query("SELECT * FROM users ORDER BY name").then(r => JSON.stringify(r.rows));
  const m = (await import("../src/lib/marketing")).marketing();
  const emails = await import("../src/lib/emails");
  const before1 = await rows();
  assert.equal(await m.consent("daniel"), null); // init: the columns, nothing else
  assert.equal((await rows()).replaceAll(',"marketing_consent_at":null,"marketing_consent_text":null', ""), before1);
  assert.equal(await m.set("daniel", "Mejla mig A"), true);
  const first = (await m.consent("daniel"))!;
  assert.equal(first.text, "Mejla mig A");
  assert.equal(await m.set("daniel", "Mejla mig B"), true); // ticked again: the first yes stays
  assert.deepEqual(await m.consent("daniel"), first);
  assert.equal(await m.set("erik", "Mejla mig A"), true);
  assert.equal(await m.count(), 2);
  for (const n of ["laget", "olof", "nobody"]) assert.equal(await m.set(n, "x"), false, n);
  assert.equal(await m.set("daniel", null), true);
  assert.equal(await m.consent("daniel"), null);
  assert.equal(await m.count(), 1);
  assert.deepEqual(await one(`SELECT marketing_consent_at, marketing_consent_text FROM users WHERE name = 'daniel'`), { marketing_consent_at: null, marketing_consent_text: null });
  await m.set("erik", null);
  // the home page's question, on Postgres: no address yet, then a pending one
  const daniel = { name: "daniel", role: "admin" as const };
  assert.equal(await emails.needsEmail(daniel), !(await u.email("daniel"))?.confirmed);
  await emails.confirmations().create("daniel", "daniel@example.se");
  assert.equal(await emails.needsEmail(daniel), false);
  assert.equal(await emails.needsEmail({ name: "laget", role: "team" }), false);
  assert.equal(await emails.needsEmail({ name: "olof", role: "admin" }), false);
  await emails.confirmations().forget("daniel");
});

test("pg: the operator's overviews: teams with club, coaches, plays, last save; accounts with teams", async () => {
  const pd = await import("../src/lib/platformdata");
  const list = await pd.teamList();
  assert.deepEqual(list.map(t => t.id), [F, B]);
  const [f, b] = list;
  assert.deepEqual([f.name, f.clubName, f.coaches, f.plays], ["Surte BK Vildkatterna", "Surte BK", 1, 1]);
  assert.deepEqual([b.name, b.clubName, b.plays], ["Annat BK F14", "Annat BK", 1]);
  assert.ok(f.lastActivity && b.lastActivity);
  const people = await pd.accountList();
  assert.ok(!people.some(p => p.role === "operator"));
  assert.deepEqual(people.find(p => p.name === "laget")?.teams, [F]);
  assert.deepEqual(people.find(p => p.name === "cia")?.teams, [B]);
  assert.equal(people.find(p => p.name === "daniel")?.twoFactor, false);
  assert.ok(people.find(p => p.name === "daniel")?.lastLogin);
});

test("pg: the audit log filters by event, name (or the account acted on), time; pages", async () => {
  const L = (await import("../src/lib/platformlog")).platformLog();
  await L.add({ event: "account-lock", name: "olof", ipHash: "h", detail: { account: "erik" } });
  await L.add({ event: "team-status", name: "olof", ipHash: "h", detail: { team: B } });
  assert.deepEqual((await L.query({ name: "erik" }, 10)).map(e => e.event), ["account-lock"]);
  assert.deepEqual((await L.query({ event: "team-status" }, 10)).map(e => e.detail), [{ team: B }]);
  assert.equal((await L.query({ name: "olof" }, 10)).length, 2);
  assert.equal((await L.query({ from: new Date(Date.now() + 86400_000).toISOString() }, 10)).length, 0);
  assert.equal((await L.query({ to: new Date(Date.now() - 86400_000).toISOString() }, 10)).length, 0);
  assert.deepEqual((await L.query({}, 1, 1)).map(e => e.event), ["account-lock"]);
});
