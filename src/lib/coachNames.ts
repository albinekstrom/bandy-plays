/* A coach's display name ("Albin Ekström") and the club login (/login: Klubb + Namn).

   - users.name stays the internal key everywhere (sessions, cookies, memberships, comments,
     invites). The display name is what a coach types at /login and what everyone sees.
   - An account without a stored display name (every account from before) shows its name
     capitalised: `daniel` is "Daniel". Nothing is written for that (derived on read).
   - Unique per club, case-insensitively: compared by displayKey() (computed here, not by
     SQL lower(), so the database's locale never matters). Within a club, the display names
     and the internal names of its coach accounts are all different login handles (users.ts:
     addCoach, setDisplayName), so a name typed at /login finds at most one account.
   - Pure: no database here (users.ts stores, clubLogin.ts looks up). */

export const MAX_DISPLAY = 40;
/* Latin-script letters (å, ä, ö, é, ł ... included), each with at most two combining marks,
   and spaces, hyphens, apostrophes and full stops between them, starting with a letter. Only
   Latin, so no look-alike from another script ("Dаniel" with a Cyrillic а) can pass for a
   coach, and no invisible character (below) can make a second "Daniel". Nothing that <Rich>
   reads as markup (* [ ] ( )): a display name is shown inside strings that go through <Rich>. */
const LETTER = String.raw`(?=\p{L})\p{Script=Latin}\p{Mn}{0,2}`;
const DISPLAY_RE = new RegExp(String.raw`^${LETTER}(?:${LETTER}|[ .'-])*$`, "u");
// zero-width, format and filler characters (incl. the Hangul fillers, also caught by the script rule)
const INVISIBLE_RE = /[\p{Default_Ignorable_Code_Point}ᅟᅠㅤﾠ]/u;

/** A display name as stored: NFKC (compatibility forms such as full-width letters become
    plain ones), one space between words, trimmed, curly apostrophes straight; null if it
    isn't one (2–MAX_DISPLAY characters, see DISPLAY_RE; nothing invisible). */
export function normalDisplay(raw: string): string | null {
  const k = raw.normalize("NFKC");
  if (INVISIBLE_RE.test(k)) return null;
  const d = k.replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ").trim();
  const n = [...d].length;
  return n >= 2 && n <= MAX_DISPLAY && DISPLAY_RE.test(d) ? d : null;
}

/** What two display names are compared by (case-insensitive), from normalDisplay(). An
    internal name (lowercase letters) is its own key, so an account without a stored display
    name has the key of its name. */
export const displayKey = (display: string) => display.toLowerCase();

/** The key of whatever was typed in a Namn field (a display name or an internal name), or null. */
export function typedKey(raw: string): string | null {
  const d = normalDisplay(raw);
  return d ? displayKey(d) : null;
}

/** The display name of an account that has none stored: its name capitalised. */
export const derivedDisplay = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** What is shown for `name`: its stored display name, else derivedDisplay(). */
export const shownName = (name: string, stored: string | null | undefined) => stored || derivedDisplay(name);

const KEEP = new Set(["å", "ä", "ö"]);
const FOLD: Record<string, string> = { ø: "o", æ: "ae", œ: "oe", ß: "ss", ð: "d", þ: "th", ł: "l", đ: "d", ı: "i" };

/** The letters of a display name as an internal name could hold them (NAME_RE: a–z, å, ä,
    ö): "Albin Ekström" → "albinekström", "José" → "jose". May be empty. */
export function nameLetters(display: string): string {
  let out = "";
  for (const ch of display.toLowerCase()) {
    if (KEEP.has(ch)) { out += ch; continue; }
    const base = FOLD[ch] ?? ch.normalize("NFD").replace(/\p{M}/gu, "");
    out += base.replace(/[^a-z]/g, "");
  }
  return out;
}

const NAME_MAX = 20; // NAME_RE: 2–20 letters
// not a secret (only makes a taken name free), so the slight modulo bias doesn't matter; Web Crypto, so this file stays client-safe
const randomLetters = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => String.fromCharCode(97 + (b % 26))).join("");

/** Internal names to try for a new account with this display name, in order: its letters
    (cut to 14) and 6 random letters, each with new ones. Never seen by the coach. Always with
    the random part, so a new account never gets the name of a removed one (old comments,
    invites and links still name it). All match NAME_RE; the caller skips taken and reserved
    ones and tries the next when a write finds the name taken meanwhile. */
export function nameCandidates(display: string, tries = 5): string[] {
  const letters = nameLetters(display);
  const base = (letters.length >= 2 ? letters : "tranare").slice(0, NAME_MAX - 6);
  return Array.from({ length: tries }, () => base + randomLetters(6));
}

/** A club as the login form lists it. */
export type ClubChoice = { id: string; label: string };

/** The clubs as the login form shows them: the name, and where two clubs share a name the
    country too (and a number if that is the same as well), so every label picks one club.
    `clubs` in a stable order (users.ts: loginClubs). */
export function clubChoices(clubs: { id: string; name: string; country: string | null }[]): ClubChoice[] {
  const low = (s: string) => s.toLowerCase();
  const count = (f: (c: typeof clubs[number]) => string) => {
    const m = new Map<string, number>();
    for (const c of clubs) m.set(f(c), (m.get(f(c)) ?? 0) + 1);
    return m;
  };
  const byName = count(c => low(c.name));
  const withCountry = (c: typeof clubs[number]) => `${c.name} (${c.country ?? "–"})`;
  const byCountry = count(c => low(withCountry(c)));
  const seen = new Map<string, number>();
  return clubs.map(c => {
    if (byName.get(low(c.name)) === 1) return { id: c.id, label: c.name };
    const w = withCountry(c);
    if (byCountry.get(low(w)) === 1) return { id: c.id, label: w };
    const n = (seen.get(low(w)) ?? 0) + 1;
    seen.set(low(w), n);
    return { id: c.id, label: `${c.name} (${c.country ?? "–"} ${n})` };
  });
}

/** The club a typed label picks (case and spaces ignored), or null. */
export function clubByLabel(choices: ClubChoice[], typed: string): ClubChoice | null {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const want = norm(typed);
  return want ? choices.find(c => norm(c.label) === want) ?? null : null;
}

/** The cookie that remembers the club of the last good login in this browser (its id). */
export const CLUB_COOKIE = "lovtac_club";
