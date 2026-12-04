import { test } from "node:test";
import assert from "node:assert/strict";
import { CLUB_LIST } from "../src/lib/clubList";
import { allowedErrors, foldClub, osa, prepareClubs, searchClubs, sortClubs } from "../src/lib/clubSearch";

/* The Klubb field's search (clubSearch.ts), against the real club list. */
const ALL = prepareClubs(CLUB_LIST.map(c => c.name));
const names = (q: string, limit?: number) => searchClubs(ALL, q, limit).map(h => h.name);
const first = (q: string) => names(q)[0];

test("osa: Damerau-Levenshtein with adjacent swaps as one error", () => {
  assert.equal(osa("surte", "surte"), 0);
  assert.equal(osa("", "abc"), 3);
  assert.equal(osa("abc", ""), 3);
  assert.equal(osa("edsbyn", "edsbny"), 1); // swap
  assert.equal(osa("hamarby", "hammarby"), 1); // insertion
  assert.equal(osa("vetlnada", "vetlanda"), 1);
  assert.equal(osa("kitten", "sitting"), 3);
  assert.deepEqual([1, 3, 4, 5, 6, 8, 9, 12].map(allowedErrors), [0, 0, 1, 1, 2, 2, 3, 3]);
});

test("folding: case, accents and punctuation off", () => {
  assert.equal(foldClub("Västerås SK"), "vasteras sk");
  assert.equal(foldClub("BK Ume-Trixa"), "bk ume trixa");
  assert.equal(foldClub("Mjøndalen IF"), "mjondalen if");
  assert.equal(foldClub("  Borlänge/Stora   Tuna "), "borlange stora tuna");
  assert.equal(foldClub("Stabæk"), "stabaek");
  assert.equal(foldClub("—"), "");
});

test("the list before typing: every club in Swedish order (Å Ä Ö last)", () => {
  const sorted = sortClubs(["Örebro SK Bandy", "Åby/Tjureda IF", "Västerås SK Bandyklubb", "AIK Bandy", "Äby"]);
  assert.deepEqual(sorted, ["AIK Bandy", "Västerås SK Bandyklubb", "Åby/Tjureda IF", "Äby", "Örebro SK Bandy"]);
  assert.deepEqual(searchClubs(ALL, ""), []);
  assert.deepEqual(searchClubs(ALL, "  - "), []);
});

test("affixes are ignored: surte, Surte BK and bk surte all find Surte BK", () => {
  for (const q of ["surte", "Surte", "SURTE BK", "Surte BK", "bk surte", "surte-bk"]) assert.equal(first(q), "Surte BK", q);
  assert.equal(first("sirius"), "IK Sirius BK");
  assert.equal(first("boltic"), "IF Boltic");
  // only affixes typed: they are matched as they are
  assert.ok(names("ifk").slice(0, 8).every(n => /\bIFK\b/.test(n)), names("ifk").join()); // then substrings (HIFK)
});

test("accents: Vasteras finds Västerås, å/ä/ö still rank ahead when typed", () => {
  for (const q of ["Vasteras", "västerås", "VASTERAS SK", "vasterås"]) assert.equal(first(q), "Västerås SK Bandyklubb", q);
  assert.equal(first("mjondalen"), "Mjøndalen IF Bandy");
  assert.equal(first("rattvik"), "IFK Rättvik Bandy");
  const o = names("o"), oo = names("ö");
  assert.match(o[0], /^O/); // "o" lists O before Ö
  assert.match(oo[0], /^Ö/); // "ö" lists Ö before O
  assert.ok(oo.some(n => n.startsWith("O")), "a plain O still matches ö");
  assert.equal(first("aby"), "Åby/Tjureda IF");
});

test("ranking: exact, then prefix, then word starts, then substrings", () => {
  assert.deepEqual(names("uppsala").slice(0, 3).sort(), ["IFK Uppsala", "Uppsala BoIS", "Uppsala Näs IK"]);
  assert.equal(names("uppsala")[2], "Uppsala Näs IK"); // a longer core comes after the exact ones
  assert.equal(first("dynamo"), "Dynamo Moscow"); // the name's start before a later word
  assert.ok(names("dynamo").includes("Ak Bars-Dynamo Kazan"));
  assert.equal(first("ume trixa"), "BK Ume-Trixa");
  assert.equal(first("umetrixa"), "BK Ume-Trixa"); // across the hyphen
  assert.equal(first("trixa"), "BK Ume-Trixa");
  assert.equal(first("stora tuna"), "Borlänge/Stora Tuna BK");
  assert.equal(first("tuna stora"), "Borlänge/Stora Tuna BK"); // word order doesn't matter
  const ab = names("ab");
  assert.equal(ab[0], "Åby/Tjureda IF"); // prefix before substrings
  assert.ok(ab.includes("Stabæk IF Bandy"));
});

test("typos: Damerau-Levenshtein per word and on the whole name, scaled with length", () => {
  assert.equal(first("hamarby"), "Hammarby IF Bandyförening");
  assert.equal(first("edsbuyn"), "Edsbyns IF");
  assert.equal(first("edsbnys"), "Edsbyns IF"); // a swap
  assert.equal(first("vetlnada"), "Vetlanda BK");
  assert.equal(first("sandvikn"), "Sandvikens AIK Bandy"); // still typing
  assert.equal(first("bolnäs"), "Bollnäs GoIF/BF");
  assert.equal(first("frilesas"), "Frillesås BK");
  assert.equal(first("vasteras ks"), "Västerås SK Bandyklubb"); // whole name, a swapped affix
  assert.equal(first("hammarbyif"), "Hammarby IF Bandyförening"); // a missing space
  // short words get no typos: "bor" is a prefix only
  assert.ok(names("bor").every(n => foldClub(n).includes("bor")), names("bor").join());
});

test("typos only when nothing matches as typed; nothing close gives nothing", () => {
  assert.deepEqual(names("färjestad"), ["Färjestads BK"]); // not Rakkestad IF
  assert.deepEqual(names("xyzzy"), []);
  assert.deepEqual(names("qqqqqqqq"), []);
});

test("at most `limit` hits, best first", () => {
  assert.equal(names("a").length, 10);
  assert.equal(names("a", 3).length, 3);
  const hits = searchClubs(ALL, "bandy");
  for (let i = 1; i < hits.length; i++) assert.ok(hits[i - 1].score >= hits[i].score);
});

test("highlight spans point into the original name", () => {
  const mark = (q: string) => {
    const h = searchClubs(ALL, q)[0];
    return h.spans.map(([s, e]) => h.name.slice(s, e));
  };
  assert.deepEqual(mark("vasteras"), ["Västerås"]);
  assert.deepEqual(mark("surte"), ["Surte"]);
  assert.deepEqual(mark("ume tri"), ["Ume", "Tri"]);
  assert.deepEqual(mark("umetrixa"), ["Ume-Trixa"]);
  assert.deepEqual(mark("stab"), ["Stab"]);
  const h = searchClubs(ALL, "edsbuyn")[0];
  assert.ok(h.spans.length === 1 && h.spans[0][0] === 0);
  for (const hit of searchClubs(ALL, "if")) {
    for (const [s, e] of hit.spans) assert.ok(s >= 0 && e <= hit.name.length && s < e);
  }
});

test("works on any list, also names from the database", () => {
  const P = prepareClubs(["Lovtac IF", "Test-Klubben", "Ölme BK"]);
  assert.deepEqual(searchClubs(P, "lovtac").map(h => h.name), ["Lovtac IF"]);
  assert.deepEqual(searchClubs(P, "testklubben").map(h => h.name), ["Test-Klubben"]);
  assert.deepEqual(searchClubs(P, "olme").map(h => h.name), ["Ölme BK"]);
});
