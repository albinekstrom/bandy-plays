"use client";
import { useT } from "@/lib/i18n/client";

/* Klubb and Namn, for /login and "Glömt lösenordet?". Klubb is a text field with the clubs
   as suggestions (a datalist: type to search); `club` is the last club this browser signed
   in to (or the only one). Namn takes the display name or the account's own name. */
export default function ClubFields({ clubs, club }: { clubs: string[]; club: string }) {
  const t = useT();
  return <>
    <label htmlFor="club">{t.auth.club}</label>
    <input id="club" name="club" className="field" list="clubs" defaultValue={club} placeholder={t.auth.clubSearch}
      autoComplete="organization" autoCorrect="off" spellCheck={false} maxLength={120} autoFocus={!club} required />
    <datalist id="clubs">{clubs.map(c => <option key={c} value={c} />)}</datalist>
    <label htmlFor="name">{t.auth.name}</label>
    <input id="name" name="name" className="field" autoComplete="username" autoCorrect="off" spellCheck={false} maxLength={60} autoFocus={!!club} required />
  </>;
}

/* The e-mail field that replaces them when switched. */
export function EmailField() {
  const t = useT();
  return <>
    <label htmlFor="email">{t.auth.email}</label>
    <input id="email" name="email" type="email" className="field" autoComplete="username" autoCapitalize="none" autoCorrect="off"
      spellCheck={false} maxLength={254} autoFocus required />
  </>;
}
