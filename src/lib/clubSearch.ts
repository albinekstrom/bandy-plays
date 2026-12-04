/* Finding a club as it is typed (the Klubb field, components/ClubPicker.tsx). Pure, so it runs
   the same in the browser and in tests.

   Names and the query are folded: lower case, accents off (Västerås = vasteras, Mjøndalen =
   mjondalen), punctuation as spaces (Ume-Trixa = ume trixa). Club affixes (BK, IF, IK, SK, ...)
   are dropped for the "core" words, so "surte" finds Surte BK and "bk surte" does too.
   A name is ranked by its best tier: exact > prefix of the name > every typed word starts a word
   of the name > substring > typos (Damerau-Levenshtein as optimal string alignment, per word and
   on the whole name, errors allowed growing with length; only when nothing matches better).
   Within a tier: fewer errors, a match that also holds with å/ä/ö/ø kept apart from a/o (so
   "ö" lists Ö before O), an earlier match, then Swedish order. */

/** Words that say what kind of club it is rather than which one (folded). */
const AFFIXES = new Set([
  "bk", "ik", "if", "ifk", "sk", "bs", "ff", "bf", "fk", "gf", "is", "il", "tf", "aik", "aif", "gif", "goif", "bois",
  "bandy", "bandyklubb", "bandyklubben", "bandyforening", "bandyförening", "sportklubb", "skiklubb", "o",
]);

const SPECIAL: Record<string, string> = { "ß": "ss", "æ": "ae", "ø": "o", "œ": "oe", "ł": "l", "đ": "d", "þ": "th", "ı": "i" };
const NORDIC = "åäöæø";
const ALNUM = /^[\p{L}\p{N}]+$/u;

type Word = { w: string; start: number; affix: boolean };

/** A folded text: words joined by single spaces; `map` gives for each of its characters the
    index in the original it came from (for highlighting). */
type Folded = { text: string; map: number[]; words: Word[]; core: Word[]; coreText: string };

function fold(s: string, keepNordic: boolean): Folded {
  let text = "";
  const map: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i].toLowerCase();
    const out = keepNordic && NORDIC.includes(ch) ? ch : SPECIAL[ch] ?? ch.normalize("NFD").replace(/\p{M}/gu, "");
    if (!out) continue; // a lone combining mark
    if (ALNUM.test(out)) {
      for (const c of out) { text += c; map.push(i); }
    } else if (text && !text.endsWith(" ")) {
      text += " "; map.push(i);
    }
  }
  if (text.endsWith(" ")) { text = text.slice(0, -1); map.pop(); }
  const words: Word[] = [];
  let start = 0;
  for (const w of text.split(" ")) {
    if (w) words.push({ w, start, affix: AFFIXES.has(w) });
    start += w.length + 1;
  }
  const core = words.some(w => !w.affix) ? words.filter(w => !w.affix) : words;
  return { text, map, words, core, coreText: core.map(w => w.w).join(" ") };
}

/** The folded form of a text, as the search compares it. */
export function foldClub(s: string): string {
  return fold(s, false).text;
}

/** A club made ready for searching (do it once per list). */
export type PreparedClub = { name: string; loose: Folded; strict: Folded };

export function prepareClubs(names: readonly string[]): PreparedClub[] {
  return names.map(name => ({ name, loose: fold(name, false), strict: fold(name, true) }));
}

/** All clubs in Swedish alphabetical order (the list before anything is typed). */
export function sortClubs(names: readonly string[]): string[] {
  return [...names].sort((a, b) => a.localeCompare(b, "sv"));
}

/** Optimal string alignment distance (Damerau-Levenshtein where a swapped pair is one error). */
export function osa(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2] + 1);
      cur.push(d);
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** How many typos a typed word of this length may hold: none below 4 letters. */
export function allowedErrors(len: number): number {
  return len < 4 ? 0 : len < 6 ? 1 : len < 9 ? 2 : 3;
}

/** From a typed (maybe unfinished) word to a word: to all of it, or to its start (±1 letter). */
function wordDistance(q: string, w: string): number {
  let d = osa(q, w);
  for (let n = q.length - 1; n <= q.length + 1; n++) {
    if (n > 0 && n < w.length) d = Math.min(d, osa(q, w.slice(0, n)));
  }
  return d;
}

export type ClubHit = {
  name: string;
  /** Higher is better. */
  score: number;
  /** [start, end) ranges of `name` that matched, sorted, not overlapping. */
  spans: [number, number][];
};

type Span = [number, number];
type Match = { tier: number; at: number; errors: number; spans: Span[] };

const TIER = { exact: 6, prefix: 5, words: 4, substring: 3, typo: 2 } as const;

/** What was typed, folded the same way: all words, and the words without affixes (all of
    them when there are only affixes, like "ifk"). */
type Query = { text: string; q: string[]; core: string[] };

function query(s: string, keepNordic: boolean): Query {
  const f = fold(s, keepNordic);
  return { text: f.text, q: f.words.map(w => w.w), core: f.core.map(w => w.w) };
}

const whole = (ws: Word[]): Span[] => ws.map(w => [w.start, w.start + w.w.length]);

/** Each typed word to a different word of the name that it starts; null if one doesn't. */
function wordPrefixes(q: string[], ws: Word[]): Word[] | null {
  const out: Word[] = [];
  for (const qw of q) {
    const hit = ws.find(w => !out.includes(w) && w.w.startsWith(qw));
    if (!hit) return null;
    out.push(hit);
  }
  return out;
}

function bestMatch(c: Folded, t: Query): Match | null {
  const coreQ = t.core.join(" ");
  if (c.text === t.text) return { tier: TIER.exact, at: 0, errors: 0, spans: [[0, t.text.length]] };
  if (c.coreText === coreQ) return { tier: TIER.exact, at: c.core[0].start, errors: 0, spans: whole(c.core) };
  if (c.text.startsWith(t.text)) return { tier: TIER.prefix, at: 0, errors: 0, spans: [[0, t.text.length]] };
  if (c.coreText.startsWith(coreQ)) {
    return { tier: TIER.prefix, at: c.core[0].start, errors: 0, spans: t.core.map((qw, i) => [c.core[i].start, c.core[i].start + qw.length]) };
  }
  for (const typed of t.q.length > t.core.length ? [t.q, t.core] : [t.q]) {
    const hit = wordPrefixes(typed, c.words);
    if (hit) {
      return { tier: TIER.words, at: Math.min(...hit.map(w => w.start)), errors: typed === t.q ? 0 : 0.5,
        spans: hit.map((w, i) => [w.start, w.start + typed[i].length]) };
    }
  }
  if (t.text.length >= 2) {
    const i = c.text.indexOf(t.text);
    if (i >= 0) return { tier: TIER.substring, at: i, errors: 0, spans: [[i, i + t.text.length]] };
    const j = squashedIndex(c.text, t.text.replace(/ /g, "")); // across a space or hyphen: "umetrixa"
    if (j) return { tier: TIER.substring, at: j[0], errors: 0.5, spans: [j] };
  }
  return typoMatch(c, t.core);
}

/** Where `q` (no spaces) occurs in `text` when its spaces are ignored, as a range of `text`. */
function squashedIndex(text: string, q: string): Span | null {
  if (q.length < 3) return null;
  const pos: number[] = [];
  let flat = "";
  for (let i = 0; i < text.length; i++) if (text[i] !== " ") { flat += text[i]; pos.push(i); }
  const k = flat.indexOf(q);
  return k < 0 ? null : [pos[k], pos[k + q.length - 1] + 1];
}

/** Typos: every typed word close to a different word of the name, or all of it close to the
    whole name (spaces ignored, so a missing or extra space costs nothing). */
function typoMatch(c: Folded, core: string[]): Match | null {
  let best: Match | null = null;
  const used: Word[] = [];
  const spans: Span[] = [];
  let errors = 0;
  for (const qw of core) {
    let pick: Word | null = null, d = Infinity;
    for (const w of c.words) {
      if (used.includes(w)) continue;
      const e = wordDistance(qw, w.w);
      if (e < d) { d = e; pick = w; }
    }
    if (!pick || d > allowedErrors(qw.length)) break;
    used.push(pick);
    errors += d;
    spans.push([pick.start, pick.start + Math.min(pick.w.length, qw.length)]);
  }
  if (used.length === core.length) best = { tier: TIER.typo, at: Math.min(...spans.map(s => s[0])), errors, spans };

  const flat = core.join("");
  if (flat.length >= 4) {
    for (const ws of [c.core, c.words]) {
      const d = wordDistance(flat, ws.map(w => w.w).join(""));
      if (d <= allowedErrors(flat.length) && (!best || d < best.errors)) {
        best = { tier: TIER.typo, at: ws[0].start, errors: d, spans: whole(ws) };
      }
    }
  }
  return best;
}

/** The clubs that match what was typed, best first, at most `limit`. Empty for an empty query
    (show sortClubs then) and when nothing is close. */
export function searchClubs(clubs: readonly PreparedClub[], typed: string, limit = 10): ClubHit[] {
  const loose = query(typed, false);
  if (!loose.text) return [];
  const strict = query(typed, true);
  const hits: (ClubHit & { tier: number })[] = [];
  for (const c of clubs) {
    const m = bestMatch(c.loose, loose);
    if (!m) continue;
    const s = bestMatch(c.strict, strict);
    const strictBonus = s && s.tier === m.tier && s.errors <= m.errors ? 20 : 0;
    const score = m.tier * 1000 + strictBonus - m.errors * 100 - Math.min(m.at, 40) * 0.5;
    hits.push({ name: c.name, score, tier: m.tier, spans: toOriginal(c.loose.map, m.spans) });
  }
  // typos only when nothing is spelt the way it was typed
  const close = hits.some(h => h.tier > TIER.typo) ? hits.filter(h => h.tier > TIER.typo) : hits;
  close.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "sv"));
  return close.slice(0, limit).map(({ name, score, spans }) => ({ name, score, spans }));
}

/** Folded ranges to ranges of the original name, merged. */
function toOriginal(map: number[], spans: Span[]): Span[] {
  const out = spans
    .filter(([s, e]) => e > s && s < map.length)
    .map(([s, e]): Span => [map[s], map[Math.min(e, map.length) - 1] + 1])
    .sort((a, b) => a[0] - b[0]);
  const merged: Span[] = [];
  for (const s of out) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([...s]);
  }
  return merged;
}
