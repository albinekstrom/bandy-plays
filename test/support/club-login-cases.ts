import { test } from "node:test";
import assert from "node:assert/strict";
import { CLUB_LIST } from "../../src/lib/clubList";

/* The club login (coachNames.ts, clubLogin.ts, users.ts) as one set of cases, run on the file
   store (test/club-login.test.ts) and on SQL (test/club-login-sql.test.ts). Both start from
   accounts as they are before display names: daniel (admin) and erik (old player) in the
   first team, laget (the first team's account) and olof (the operator), all with PASS. */
export const PASS = "rätt-lösen-42";

export type Ctx = {
  u: import("../../src/lib/users").UserStore;
  users: typeof import("../../src/lib/users");
  auth: typeof import("../../src/lib/auth");
  cl: typeof import("../../src/lib/clubLogin");
  names: typeof import("../../src/lib/coachNames");
  teams: typeof import("../../src/lib/teams");
};

export function clubLoginCases(get: () => Ctx, label: string) {
  let B = "", clubB = "", hash = "";
  const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
  /** /login's check without cookies: the account the form names, if PASS (or `pass`) is right. */
  const attempt = async (o: Record<string, string>, pass = PASS) => {
    const { u, auth, cl } = get();
    return (await auth.coachLogin(u, (await cl.resolveCoach(u, cl.loginInput(form(o)))) ?? "", pass))?.role ?? null;
  };
  const who = async (o: Record<string, string>) => { const { u, cl } = get(); return cl.resolveCoach(u, cl.loginInput(form(o))); };
  const add = async (name: string, display: string, team: string, club: string | null) => {
    const { u, names } = get();
    return u.addCoach({ name, hash, team, club, display, key: names.displayKey(display) });
  };

  test(`${label}: accounts from before keep their name, capitalised; the first club is listed`, async () => {
    const { u, cl, teams } = get();
    hash = (await u.credentials("daniel"))!.hash;
    assert.deepEqual(await u.displayNames(["daniel", "erik", "laget", "olof"]), {});
    const shown = await cl.shownNames(u, ["daniel", "erik"]);
    assert.deepEqual([...shown], [["daniel", "Daniel"], ["erik", "Erik"]]);
    assert.deepEqual((await u.loginClubs()).map(c => c.id), [teams.FIRST_CLUB]);
    // every bandy club is suggested (the list never tells which use Lovtac), each once; none chosen
    const f = await cl.clubField(u, undefined);
    assert.equal(f.club, "");
    assert.equal(f.clubs.length, CLUB_LIST.length);
    assert.equal(f.clubs.filter(c => c === teams.FIRST_CLUB_NAME).length, 1);
    assert.ok(f.clubs.includes("AIK Bandy") && f.clubs.includes("Minneapolis Bandolier"));
    assert.equal((await cl.clubField(u, teams.FIRST_CLUB)).club, teams.FIRST_CLUB_NAME); // remembered (cookie)
    assert.equal((await cl.clubField(u, "no-such-club")).club, "");
  });

  test(`${label}: login by club + display name or internal name, any case and spacing`, async () => {
    const club = get().teams.FIRST_CLUB_NAME;
    for (const name of ["Daniel", "daniel", " DANIEL "]) assert.equal(await attempt({ by: "club", club, name }), "admin", name);
    assert.equal(await attempt({ by: "club", club: club.toLowerCase(), name: "Erik" }), "player");
    // a form without a club field (from before): the internal name, as before
    assert.equal(await attempt({ name: "daniel" }), "admin");
  });

  test(`${label}: the same display name in two clubs; refused twice in one club, case-insensitively`, async () => {
    const { u, teams } = get();
    clubB = await u.createClub("Annat BK", "SE");
    B = (await u.createTeam({ name: "Annat BK P12", clubId: clubB })).id;
    const a = await add("albinekstrom", "Albin Ekström", teams.FIRST_TEAM, teams.FIRST_CLUB);
    assert.ok(a.ok);
    const b = await add("albinekstromb", "Albin Ekström", B, clubB);
    assert.ok(b.ok);
    assert.deepEqual(await add("albinekx", "ALBIN EKSTRÖM", teams.FIRST_TEAM, teams.FIRST_CLUB), { ok: false, why: "display" });
    assert.deepEqual(await add("danielx", "daniel", teams.FIRST_TEAM, teams.FIRST_CLUB), { ok: false, why: "display" }); // an account from before
    assert.deepEqual(await add("albinekstrom", "Någon Annan", B, clubB), { ok: false, why: "name" });
    assert.equal(await u.account("albinekx"), null);
    assert.equal(await u.teamOf("albinekstromb"), B);
    assert.deepEqual(await u.members(B), [{ name: "albinekstromb", role: "admin" }]);
    assert.deepEqual(await u.displayNames(["albinekstrom", "daniel"]), { albinekstrom: "Albin Ekström" });
    // both clubs are listed now; each login finds the account of its own club
    assert.equal((await u.loginClubs()).length, 2);
    const f = await get().cl.clubField(u, undefined); // a club that isn't in the list is suggested too
    assert.ok(f.clubs.includes("Annat BK") && f.clubs.length === CLUB_LIST.length + 1);
    assert.equal(await who({ by: "club", club: teams.FIRST_CLUB_NAME, name: "albin ekström" }), "albinekstrom");
    assert.equal(await who({ by: "club", club: "Annat BK", name: "Albin  Ekström" }), "albinekstromb");
    assert.equal(await who({ by: "club", club: "Annat BK", name: "albinekstromb" }), "albinekstromb"); // its internal name works too
    assert.equal(await who({ by: "club", club: "Annat BK", name: "Daniel" }), null); // not his club
  });

  test(`${label}: login by a confirmed e-mail address only`, async () => {
    const { u } = get();
    assert.equal(await u.setConfirmedEmail("albinekstrom", "albin@example.se"), "ok");
    assert.equal(await attempt({ by: "email", email: " Albin@Example.se " }), "admin");
    assert.equal(await attempt({ by: "email", email: "nobody@example.se" }), null);
    assert.equal(await attempt({ by: "email", email: "inte en adress" }), null);
  });

  test(`${label}: every failure is the same null; the rate-limit key comes from the input only`, async () => {
    const { cl, teams } = get();
    const club = teams.FIRST_CLUB_NAME;
    const fails: Record<string, string>[] = [
      { by: "club", club, name: "Okänd Person" }, // unknown name
      { by: "club", club: "Ingen Klubb", name: "Daniel" }, // unknown club
      { by: "club", club: "AIK Bandy", name: "Daniel" }, // a listed club that has no account here
      { by: "club", club: "", name: "" },
      { by: "club", club, name: "Laget" }, // the team account never signs in with a password
      { by: "club", club, name: "Olof" }, // the operator is in no club
      { name: "olof" }, // ... and refused by name too (coachLogin)
      { by: "club", club, name: "x[y](z)" }, // not a name at all
    ];
    for (const f of fails) assert.equal(await attempt(f), null, JSON.stringify(f));
    assert.equal(await attempt({ by: "club", club, name: "Daniel" }, "fel lösen"), null); // wrong password
    // the key is the same text whether or not the account exists (no lookup)
    const key = (o: Record<string, string>) => cl.limitName(cl.loginInput(form(o)));
    assert.equal(key({ by: "club", club: "Surte  BK", name: "DANIEL" }), "c:surte bk:daniel");
    assert.equal(key({ by: "club", club: "Surte BK", name: "Okänd" }), "c:surte bk:okänd");
    assert.equal(key({ by: "email", email: "A@B.se" }), "e:a@b.se");
    assert.equal(key({ name: "daniel" }), "daniel");
    // after resolving: one count per account, whichever handle was typed; else the typed key
    const guardKeys = async (o: Record<string, string>) => {
      const i = cl.loginInput(form(o));
      return cl.accountKeyGuards(await cl.resolveCoach(get().u, i), i, "ip").guards.map(g => g.key);
    };
    const same = await guardKeys({ by: "club", club, name: "Albin Ekström" });
    assert.deepEqual(await guardKeys({ by: "club", club, name: "albinekstrom" }), same);
    assert.deepEqual(await guardKeys({ by: "email", email: "albin@example.se" }), same);
    assert.deepEqual(same, ["login-acct:pair:acct:albinekstrom:ip", "login-acct:name:acct:albinekstrom"]);
    assert.deepEqual(await guardKeys({ by: "club", club, name: "Okänd" }), ["login-acct:pair:typed:c:surte bk:okänd:ip", "login-acct:name:typed:c:surte bk:okänd"]);
  });

  test(`${label}: a coach changes his display name; it stays unique and his own name still works`, async () => {
    const { u, names, teams } = get();
    const F = teams.FIRST_CLUB_NAME;
    const set = (n: string, d: string, club: string | null = teams.FIRST_CLUB) => u.setDisplayName(n, club, d, names.displayKey(d));
    assert.equal(await set("daniel", "Daniel Andersson"), "ok");
    assert.equal(await who({ by: "club", club: F, name: "daniel andersson" }), "daniel");
    assert.equal(await who({ by: "club", club: F, name: "daniel" }), "daniel"); // his internal name
    assert.equal(await set("erik", "daniel andersson"), "taken");
    assert.equal(await set("erik", "Daniel"), "taken"); // daniel's internal name stays his in the club
    assert.equal(await add("dan", "Daniel", teams.FIRST_TEAM, teams.FIRST_CLUB).then(r => r.ok), false);
    assert.equal(await set("erik", "Albin Ekström"), "taken");
    assert.equal(await set("albinekstrom", "albin ekström"), "ok"); // his own, in other letters
    assert.equal(await set("laget", "Laget"), "missing"); // never the team account
    assert.equal(await set("olof", "Olof"), "missing"); // nor the operator
    assert.equal(await set("erik", "Albin Ekström", clubB), "taken"); // as the other club sees it: its Albin
    assert.deepEqual(await u.displayNames(["daniel", "erik"]), { daniel: "Daniel Andersson" });
    assert.equal(await get().cl.shownAs(u, "daniel"), "Daniel Andersson");
  });
}
