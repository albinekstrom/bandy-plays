/* The club login (/login and "Glömt lösenordet?"): which account a form names.

   - "club": Klubb (a label from clubChoices) + Namn (a display name, or the internal name,
     so `daniel` keeps working), among the club's coach accounts (users.findCoach).
   - "email": a CONFIRMED address (users.nameByEmail: never the team account or the operator).
   - "name": an internal name alone, as before clubs (a form without a club field).
   The same lookups run whatever exists, and the caller gives every failure the same answer;
   resolving never tells whether a club, name or address exists. */
import "server-only";
import { normalEmail, NAME_RE, type UserStore } from "./users";
import { clubByLabel, clubChoices, shownName, typedKey } from "./coachNames";

export type LoginBy =
  | { by: "club"; club: string; name: string }
  | { by: "email"; email: string }
  | { by: "name"; name: string };

const field = (form: FormData, k: string) => String(form.get(k) ?? "");

/** What a login (or reset) form names: an e-mail address when `by` is "email", Klubb + Namn
    when the form has a club field, else the internal name (older forms). */
export function loginInput(form: FormData): LoginBy {
  if (field(form, "by") === "email") return { by: "email", email: field(form, "email").slice(0, 300) };
  if (form.has("club")) return { by: "club", club: field(form, "club").slice(0, 300), name: field(form, "name").slice(0, 300) };
  return { by: "name", name: field(form, "name").slice(0, 300) };
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** The per-name part of the rate-limit keys (accountGuards): the club and the typed name
    (case and spaces ignored), the address, or the internal name. Built from the input only,
    so it is the same whether or not the account exists. */
export function limitName(i: LoginBy): string {
  if (i.by === "email") return "e:" + (normalEmail(i.email) ?? "?");
  if (i.by === "club") return "c:" + norm(i.club) + ":" + (typedKey(i.name) ?? "?");
  const n = i.name.trim().toLowerCase();
  return NAME_RE.test(n) ? n : "?";
}

/** The internal name of the coach account `i` names, or null. Every path runs its lookup
    (with an empty value when the input can't match), so the time doesn't tell either. */
export async function resolveCoach(u: UserStore, i: LoginBy): Promise<string | null> {
  if (i.by === "email") return u.nameByEmail(normalEmail(i.email) ?? "");
  if (i.by === "name") {
    const n = i.name.trim().toLowerCase();
    return NAME_RE.test(n) ? n : null; // as before: coachLogin reads it (and refuses the operator)
  }
  const club = clubByLabel(clubChoices(await u.loginClubs()), i.club);
  return u.findCoach(club?.id ?? "", typedKey(i.name) ?? "");
}

/** What is shown for these accounts, by internal name: the display name (coachNames.ts). */
export async function shownNames(u: UserStore, names: string[]): Promise<Map<string, string>> {
  const all = [...new Set(names)];
  const stored = await u.displayNames(all);
  return new Map(all.map(n => [n, shownName(n, stored[n])]));
}

/** What is shown for one account. */
export async function shownAs(u: UserStore, name: string): Promise<string> {
  return (await shownNames(u, [name])).get(name)!;
}

/** The Klubb field of the login forms: every club's label (alphabetical), and the one to
    start with: the club this browser last signed in to (`remembered`, CLUB_COOKIE), else the
    only club, else none. */
export async function clubField(u: UserStore, remembered: string | undefined): Promise<{ clubs: string[]; club: string }> {
  const choices = clubChoices(await u.loginClubs());
  const pick = choices.find(c => c.id === remembered) ?? (choices.length === 1 ? choices[0] : null);
  return { clubs: choices.map(c => c.label).sort((a, b) => a.localeCompare(b, "sv")), club: pick?.label ?? "" };
}
