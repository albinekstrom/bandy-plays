import { test } from "node:test";
import assert from "node:assert/strict";
import { sv } from "../src/lib/i18n/sv";
import { en } from "../src/lib/i18n/en";
import { fromAcceptLanguage } from "../src/lib/i18n";
import { bandy } from "../src/lib/sports";

/** Every path to a leaf (string or function); arrays are leaves per index. */
function leaves(o: unknown, path = ""): Record<string, unknown> {
  if (typeof o === "string" || typeof o === "function") return { [path]: o };
  if (Array.isArray(o)) return Object.assign({}, ...o.map((v, i) => leaves(v, `${path}[${i}]`)));
  if (o && typeof o === "object") {
    return Object.assign({}, ...Object.entries(o).map(([k, v]) => leaves(v, path ? `${path}.${k}` : k)));
  }
  return { [path]: o };
}

const S = leaves(sv), E = leaves(en);

test("sv and en have identical key sets", () => {
  const onlySv = Object.keys(S).filter(k => !(k in E));
  const onlyEn = Object.keys(E).filter(k => !(k in S));
  assert.deepEqual(onlySv, [], "missing in en");
  assert.deepEqual(onlyEn, [], "missing in sv");
});

test("no empty strings", () => {
  for (const [name, all] of [["sv", S], ["en", E]] as const) {
    for (const [k, v] of Object.entries(all)) {
      assert.ok(typeof v === "function" || (typeof v === "string" && v.trim() !== ""), `${name}.${k} is empty`);
    }
  }
});

test("functions in sv and en agree on what they return (a string, or the same object shape)", () => {
  const args = [3, 2, 1];
  for (const [k, f] of Object.entries(S)) {
    if (typeof f !== "function") continue;
    const g = E[k] as (...a: unknown[]) => unknown;
    const a = (f as (...a: unknown[]) => unknown)(...args), b = g(...args);
    assert.equal(typeof a, typeof b, k);
    if (typeof a === "object") assert.deepEqual(Object.keys(a as object), Object.keys(b as object), k);
  }
});

test("every bandy position has a name and a short code in both languages", () => {
  for (const d of [sv, en]) {
    for (const p of bandy.positions) assert.ok(d.sports.bandy.positions[p.code], p.code);
  }
  for (const p of bandy.positions) assert.ok(en.sports.bandy.codes[p.code], p.code);
});

test("Accept-Language picks the best supported language", () => {
  assert.equal(fromAcceptLanguage("en-GB,en;q=0.9"), "en");
  assert.equal(fromAcceptLanguage("sv-SE,sv;q=0.9,en;q=0.5"), "sv");
  assert.equal(fromAcceptLanguage("de,en;q=0.5"), "en");
  assert.equal(fromAcceptLanguage("en;q=0.4,sv;q=0.8"), "sv");
  assert.equal(fromAcceptLanguage("de,fr"), null);
  assert.equal(fromAcceptLanguage(""), null);
  assert.equal(fromAcceptLanguage(null), null);
});
