/* Shared i18n core (server and client): the locales and the dictionaries. sv.ts is the source of truth; en.ts must have the same
   shape, so a missing translation fails the typecheck. */
import { sv, type Dict } from "./sv";
import { en } from "./en";

export const LOCALES = ["sv", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "sv";
export const LOCALE_COOKIE = "lang";
export type { Dict };

export const isLocale = (v: unknown): v is Locale => typeof v === "string" && (LOCALES as readonly string[]).includes(v);

const DICTS: Record<Locale, Dict> = { sv, en };
export const dictOf = (l: Locale): Dict => DICTS[l];

/** BCP 47 tag for Intl formatting. */
export const intlTag = (l: Locale) => (l === "sv" ? "sv-SE" : "en-GB");
