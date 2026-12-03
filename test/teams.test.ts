import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* Clubs and teams (#11) on the file store: the first team takes over everything from before
   teams, and two teams on the same store never see each other's plays, comments, settings,
   invites or team links. The Neon store runs the same rules in SQL (users.ts, store.ts). */
process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";

let users: typeof import("../src/lib/users");
let teams: typeof import("../src/lib/teams");
let auth: typeof import("../src/lib/auth");
let lib: typeof import("../src/lib/store");
let comments: typeof import("../src/lib/comments");
let invites: typeof import("../src/lib/invites");
let lineups: typeof import("../src/lib/lineupStore");
let newPlayData: typeof import("../src/lib/play").newPlayData;
let u: import("../src/lib/users").UserStore;
let B: string; // a second team, in another club

const OLD_PLAY = "11111111-1111-4111-8111-111111111111";
const OLD_INVITE = "gammal-inbjudan-1234567890";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

before(async () => {
  delete process.env.DATABASE_URL;
  delete process.env.APP_PASSWORD;
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-teams-")));
  // the store as it was before teams: one team, global settings, plays and invites without a team
  mkdirSync(".data");
  const json = (f: string, v: unknown) => writeFileSync(join(".data", f), JSON.stringify(v));
  json("users.json", [
    { name: "daniel", hash: "h", role: "admin", ver: 0 },
    { name: "erik", hash: "h", role: "player", ver: 0 },
    { name: "laget", hash: "h", role: "team", ver: 3 },
    { name: "olof", hash: "h", role: "operator", ver: 0 },
  ]);
  json("settings.json", { teamName: "Gamla Namnet", teamPlays: JSON.stringify([OLD_PLAY]), teamLink: "L".repeat(24), lineup: JSON.stringify({ players: [] }) });
  json("plays.json", [{ id: OLD_PLAY, name: "Gammalt spel", updatedAt: "2026-01-01T00:00:00.000Z", pieces: [], steps: [{ id: "s1", arrows: [] }], tags: ["hörna"] }]);
  const day = 86400_000;
  json("invites.json", [{ id: "22222222-2222-4222-8222-222222222222", hash: sha(OLD_INVITE), createdBy: "daniel", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + day).toISOString() }]);

  users = await import("../src/lib/users");
  teams = await import("../src/lib/teams");
  auth = await import("../src/lib/auth");
  lib = await import("../src/lib/store");
  comments = await import("../src/lib/comments");
  invites = await import("../src/lib/invites");
  lineups = await import("../src/lib/lineupStore");
  ({ newPlayData } = await import("../src/lib/play"));
  u = await users.usersReady(); // runs the first-team migration
});

const me = (name: string, role: import("../src/lib/users").Role, team: string) => ({ name, role, team });

/* ---------- the first team ---------- */

test("the first init makes one team for everything there was, named from the old setting", async () => {
  const first = await u.team(teams.FIRST_TEAM);
  assert.equal(first?.name, "Gamla Namnet");
  assert.equal(first?.clubId, teams.FIRST_CLUB);
  assert.equal(first?.sport, "bandy");
  // the coaches join it; the old team account belongs to it without a membership; the operator is in no team
  assert.equal(await u.teamOf("daniel"), teams.FIRST_TEAM);
  assert.equal(await u.teamOf("erik"), teams.FIRST_TEAM);
  assert.equal(await u.teamOf("laget"), teams.FIRST_TEAM);
  assert.equal(await u.teamOf("olof"), null);
  assert.deepEqual((await u.members(teams.FIRST_TEAM)).map(m => m.name), ["daniel", "erik"]);
  // its settings are the old rows, as they were
  assert.equal(await u.teamName(teams.FIRST_TEAM), "Gamla Namnet");
  assert.deepEqual(await u.teamPlays(teams.FIRST_TEAM), [OLD_PLAY]);
  assert.equal(await u.teamLink(teams.FIRST_TEAM), "L".repeat(24));
  assert.deepEqual(await lineups.readLineup(teams.FIRST_TEAM), { players: [] });
  assert.equal(await u.teamByLink("L".repeat(24)), teams.FIRST_TEAM);
  assert.deepEqual(await u.teamAccount(teams.FIRST_TEAM), { name: "laget", version: 3 });
});

test("the migration is idempotent, also when cold starts run it at once", async () => {
  await Promise.all([u.migrateTeams(), u.migrateTeams(), u.migrateTeams()]);
  await u.migrateTeams();
  const { readFileSync } = await import("node:fs");
  const file = JSON.parse(readFileSync(join(".data", "teams.json"), "utf8")) as { clubs: unknown[]; teams: { id: string }[] };
  assert.equal(file.teams.filter(t => t.id === teams.FIRST_TEAM).length, 1);
  assert.equal(file.clubs.length, 1);
  assert.equal(file.teams.length, 1);
  assert.deepEqual((await u.members(teams.FIRST_TEAM)).map(m => m.name), ["daniel", "erik"]);
});

test("plays and invites with no team belong to the first team; opening one writes nothing", async () => {
  const first = lib.store(teams.FIRST_TEAM);
  const { readFileSync } = await import("node:fs");
  const before = readFileSync(join(".data", "plays.json"), "utf8");
  assert.equal((await first.get(OLD_PLAY))?.name, "Gammalt spel");
  assert.ok((await first.list()).some(p => p.id === OLD_PLAY));
  assert.equal(readFileSync(join(".data", "plays.json"), "utf8"), before);
  // an old open tab saves without rev: to its own (the first) team, which it stays in
  const saved = await first.update(OLD_PLAY, "Sparat", newPlayData());
  assert.ok(saved && saved !== "conflict");
  assert.equal((await first.get(OLD_PLAY))?.name, "Sparat");
  assert.equal("teamId" in (await first.get(OLD_PLAY))!, false); // never sent on
  assert.equal(await invites.invites().valid(OLD_INVITE), teams.FIRST_TEAM);
});

test("a coach account an older deployment makes after the migration joins the first team at its first request", async () => {
  // made without a team, as the old code's invite does, after this process already migrated
  const v = (await u.add("gunnar", "h", "admin"))!;
  assert.equal(await u.teamOf("gunnar"), null);
  assert.deepEqual(await auth.sessionUser({ name: "gunnar", version: v }, u), { name: "gunnar", role: "admin", team: teams.FIRST_TEAM });
  assert.equal(await u.teamOf("gunnar"), teams.FIRST_TEAM);
  // not the operator, not a team account
  assert.equal(await auth.sessionUser({ name: "olof", version: 0 }, u), null);
  assert.equal(await u.teamOf("olof"), null);
  // gone again, memberships and all
  assert.equal((await u.remove("gunnar", { version: v, role: "admin" })).ok, true);
  assert.deepEqual((await u.members(teams.FIRST_TEAM)).map(m => m.name), ["daniel", "erik"]);
});

/* ---------- a second team ---------- */

test("a second team in another club; a trainer joins it with his account in one write", async () => {
  const club = await u.createClub("Annat BK", "SE");
  const team = await u.createTeam({ name: "Annat BK P12", clubId: club });
  B = team.id;
  assert.notEqual(B, teams.FIRST_TEAM);
  assert.ok(await u.add("bo", "h", "admin", B));
  assert.equal(await u.teamOf("bo"), B);
  assert.equal(await u.teamName(B), "Annat BK P12");
  // a taken name joins nothing
  assert.equal(await u.add("daniel", "x", "admin", B), null);
  assert.deepEqual((await u.members(B)).map(m => m.name), ["bo"]);
  // with two teams, the migration no longer puts accounts without a team in the first one
  assert.ok(await u.add("ulla", "h", "admin"));
  await u.migrateTeams();
  assert.equal(await u.teamOf("ulla"), null);
  assert.equal(await auth.sessionUser({ name: "ulla", version: (await u.account("ulla"))!.version }, u), null);
});

test("two teams can't list, read, save, tag, share or remove each other's plays", async () => {
  const a = lib.store(teams.FIRST_TEAM), b = lib.store(B);
  const pa = await a.create("A:s spel", newPlayData());
  const pb = await b.create("B:s spel", newPlayData(), ["b"]);
  assert.deepEqual((await b.list()).map(p => p.id), [pb.id]);
  assert.ok(!(await a.list()).some(p => p.id === pb.id));
  assert.equal(await b.get(pa.id), null);
  assert.equal(await b.get(OLD_PLAY), null); // the first team's old play too
  assert.equal(await b.has(pa.id), false);
  assert.equal(await b.update(pa.id, "kapad", newPlayData()), null);
  assert.equal(await b.update(pa.id, "kapad", newPlayData(), 0), null); // not found, never "conflict"
  assert.equal(await b.setTags(pa.id, ["x"]), false);
  await b.share(pa.id, "t".repeat(24));
  assert.equal((await a.get(pa.id))?.shareToken ?? null, null);
  assert.equal(await b.remove(pa.id), false);
  assert.equal((await a.get(pa.id))?.name, "A:s spel");
  // data can't move a play: a teamId in a save is just data
  await b.update(pb.id, "B:s spel", { ...newPlayData(), teamId: teams.FIRST_TEAM } as never);
  assert.equal(await a.get(pb.id), null);
  assert.equal((await b.get(pb.id))?.name, "B:s spel");
  // a share link shows the play with its own team (for the "Delat av" line)
  await b.share(pb.id, "s".repeat(24));
  const shared = await lib.sharedPlay("s".repeat(24));
  assert.equal(shared?.team, B);
  assert.equal(shared?.play.id, pb.id);
  assert.equal(shared?.play.shareToken, undefined);
});

test("canSee and visible: only the user's own team; the team login only what is shared; the operator nothing", async () => {
  const a = lib.store(teams.FIRST_TEAM), b = lib.store(B);
  const pa = (await a.list())[0], pb = (await b.list())[0];
  const bo = me("bo", "admin", B), daniel = me("daniel", "admin", teams.FIRST_TEAM);
  assert.equal(await auth.canSee(bo, pb.id), true);
  assert.equal(await auth.canSee(bo, pa.id), false);
  assert.equal(await auth.canSee(bo, OLD_PLAY), false);
  assert.equal(await auth.canSee(daniel, pb.id), false);
  assert.equal(await auth.canSee(daniel, OLD_PLAY), true);
  // B's team login sees B's shared plays only, never A's even if its id is in B's list
  await u.setTeamPlays(B, [pb.id, pa.id]);
  const lagB = me("lagb", "team", B);
  assert.equal(await auth.canSee(lagB, pb.id), true);
  assert.equal(await auth.canSee(lagB, pa.id), false);
  assert.deepEqual((await auth.visible(lagB, await b.list())).map(p => p.id), [pb.id]);
  // the first team's login: its own shared list, untouched by B's
  const laget = me("laget", "team", teams.FIRST_TEAM);
  assert.deepEqual(await u.teamPlays(teams.FIRST_TEAM), [OLD_PLAY]);
  assert.equal(await auth.canSee(laget, OLD_PLAY), true);
  assert.equal(await auth.canSee(laget, pb.id), false);
  assert.equal(await auth.canSee(me("olof", "operator", teams.FIRST_TEAM), OLD_PLAY), false);
  assert.deepEqual(await auth.visible(me("olof", "operator", teams.FIRST_TEAM), await a.list()), []);
});

test("comments: another team's play is closed to reading and writing, and counts are per play asked for", async () => {
  const pb = (await lib.store(B).list())[0];
  const c = comments.comments();
  await c.add({ playId: pb.id, step: null, line: null, author: "BO", account: "bo", body: "hej" });
  await c.add({ playId: OLD_PLAY, step: null, line: null, author: "DANIEL", account: "daniel", body: "hej" });
  // the routes check canSee(me, play) before comments().list/add/remove
  assert.equal(await auth.canSee(me("daniel", "admin", teams.FIRST_TEAM), pb.id), false);
  assert.deepEqual(await c.counts([OLD_PLAY]), { [OLD_PLAY]: 1 });
  assert.deepEqual(Object.keys(await c.counts([pb.id])), [pb.id]);
});

test("settings are per team: name, lineup, shared plays and link", async () => {
  await u.setTeamName(B, "Annat BK F14");
  await lineups.writeLineup(B, { players: [{ id: "p1", name: "Ada", pos: "MV" }] });
  assert.equal(await u.teamName(B), "Annat BK F14");
  assert.equal(await u.teamName(teams.FIRST_TEAM), "Gamla Namnet");
  assert.deepEqual(await lineups.readLineup(teams.FIRST_TEAM), { players: [] });
  assert.equal((await lineups.readLineup(B))?.players[0].name, "Ada");
  // the first team's name change also goes to the old row (an older deployment reads that)
  await u.setTeamName(teams.FIRST_TEAM, "Surte BK Vildkatterna");
  assert.equal(await u.teamName(teams.FIRST_TEAM), "Surte BK Vildkatterna");
  const { readFileSync } = await import("node:fs");
  const s = JSON.parse(readFileSync(join(".data", "settings.json"), "utf8")) as Record<string, string>;
  assert.equal(s.teamName, "Surte BK Vildkatterna");
  assert.equal(s[`team:${B}:teamPlays`] !== undefined, true);
});

test("each team has its own team account, and a team's link only logs in to it", async () => {
  const name = teams.newTeamAccountName();
  assert.match(name, users.NAME_RE);
  const v = (await u.add(name, "h", "team", B))!;
  await u.setTeamLink(B, "B".repeat(24));
  assert.deepEqual(await u.teamAccount(B), { name, version: v });
  assert.equal(await u.teamByLink("B".repeat(24)), B);
  assert.equal(await u.teamByLink("L".repeat(24)), teams.FIRST_TEAM);
  assert.equal(await u.teamByLink("X".repeat(24)), null);
  assert.equal(await u.teamOf(name), B);
  const s = await auth.sessionUser({ name, version: v }, u);
  assert.deepEqual(s, { name, role: "team", team: B });
  assert.equal(await auth.canSee(s, OLD_PLAY), false);
  // closing B's login leaves the first team's alone
  await u.setTeamLink(B, null);
  assert.equal((await u.remove(name, { version: v, role: "team" })).ok, true);
  assert.equal(await u.teamAccount(B), null);
  assert.equal(await u.teamByLink("B".repeat(24)), null);
  assert.equal(await u.teamByLink("L".repeat(24)), teams.FIRST_TEAM);
  assert.deepEqual(await u.teamAccount(teams.FIRST_TEAM), { name: "laget", version: 3 });
});

test("invites belong to a team: listed, withdrawn and accepted only there", async () => {
  const inv = invites.invites();
  const made = await inv.create("bo", B);
  assert.equal(await inv.valid(made.token), B);
  assert.ok((await inv.pending(B)).some(i => i.id === made.id));
  assert.ok(!(await inv.pending(teams.FIRST_TEAM)).some(i => i.id === made.id));
  assert.ok((await inv.pending(teams.FIRST_TEAM)).some(i => i.createdBy === "daniel")); // the old one
  await inv.withdraw(made.id, teams.FIRST_TEAM); // another team's: nothing happens
  assert.equal(await inv.valid(made.token), B);
  const taken = (await inv.use(made.token, "cia"))!;
  assert.equal(taken.team, B);
  assert.ok(await u.add("cia", "h", "admin", taken.team)); // as acceptInvite does
  assert.equal(await u.teamOf("cia"), B);
});

test("the last trainer of a team can't go, whatever other teams have; a removed account leaves its teams", async () => {
  const daniel = (await u.account("daniel"))!;
  // the first team's only admin, though B has two
  assert.deepEqual(await u.remove("daniel", { version: daniel.version, role: "admin" }), { ok: false, why: "last-admin" });
  assert.deepEqual(await u.setRole("daniel", "player"), { ok: false, why: "last-admin" });
  const bo = (await u.account("bo"))!;
  assert.equal((await u.remove("bo", { version: bo.version, role: "admin" })).ok, true);
  const cia = (await u.account("cia"))!;
  assert.deepEqual(await u.remove("cia", { version: cia.version, role: "admin" }), { ok: false, why: "last-admin" });
  // a new account with a removed one's name is in no team
  assert.ok(await u.add("bo", "h", "admin"));
  assert.equal(await u.teamOf("bo"), null);
  assert.deepEqual((await u.members(B)).map(m => m.name), ["cia"]);
});

test("settingKey: the first team keeps the old keys, other teams get their own", () => {
  assert.equal(teams.settingKey(teams.FIRST_TEAM, "team_link"), "team_link");
  assert.equal(teams.settingKey("abc", "team_link"), "team:abc:team_link");
  assert.equal(teams.teamOfKey("team_link", "team_link"), teams.FIRST_TEAM);
  assert.equal(teams.teamOfKey("team:abc:team_link", "team_link"), "abc");
  assert.equal(teams.teamOfKey("team::team_link", "team_link"), null);
  assert.equal(teams.teamOfKey("team:abc:lineup", "team_link"), null);
});
