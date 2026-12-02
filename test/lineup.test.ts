import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLineup, tidySubs, defaultLineup } from "../src/lib/lineup";

const base = () => defaultLineup().players;

test("parseLineup keeps a substitution to a player on the ice", () => {
  const ps = [...base(), { id: "s1", name: "Kalle", pos: "A", replaces: "p2" }];
  const l = parseLineup({ players: ps })!;
  assert.equal(l.players.find(p => p.id === "s1")!.replaces, "p2");
});

test("parseLineup drops substitutions that point nowhere or come from the ice", () => {
  const ps = [
    ...base().map(p => (p.id === "p3" ? { ...p, replaces: "p2" } : p)), // on the ice himself
    { id: "s1", name: "", pos: "A", replaces: "nobody" },
    { id: "s2", name: "", pos: "B", replaces: "s1" }, // another substitute
  ];
  const l = parseLineup({ players: ps })!;
  for (const id of ["p3", "s1", "s2"]) assert.equal(l.players.find(p => p.id === id)!.replaces, undefined, id);
});

test("a lineup without substitutions reads as before", () => {
  const l = parseLineup({ players: base() })!;
  assert.deepEqual(l.players, base());
});

test("tidySubs drops a substitution when the replaced player goes to the bench", () => {
  const ps = [...base(), { id: "s1", name: "", pos: "A", replaces: "p2" }];
  const benched = ps.map(p => (p.id === "p2" ? { id: p.id, name: p.name, pos: p.pos } : p));
  assert.equal(tidySubs(benched).find(p => p.id === "s1")!.replaces, undefined);
  assert.equal(tidySubs(ps).find(p => p.id === "s1")!.replaces, "p2");
});
