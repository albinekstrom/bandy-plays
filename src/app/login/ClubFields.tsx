"use client";
import { useT } from "@/lib/i18n/client";
import ClubPicker from "@/components/ClubPicker";

/* Klubb and Namn, for /login and "Glömt lösenordet?". Klubb is a text field with the clubs
   in a list below it (ClubPicker: type to search); `club` is the last club this browser
   signed in to (or the only one). Namn takes the display name or the account's own name. */
export default function ClubFields({ clubs, club }: { clubs: string[]; club: string }) {
  const t = useT();
  return <>
    <label htmlFor="club">{t.auth.club}</label>
    <ClubPicker clubs={clubs} club={club} autoFocus={!club} />
    <label htmlFor="name">{t.auth.name}</label>
    <input id="name" name="name" className="field field-name" autoComplete="username" autoCorrect="off" spellCheck={false} maxLength={60} autoFocus={!!club} required />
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
