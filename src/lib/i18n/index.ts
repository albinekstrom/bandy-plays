/* Shared i18n core (server and client): the locales, the dictionaries and the
   Accept-Language negotiation. sv.ts is the source of truth; en.ts must have the same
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

/** The best supported locale in an Accept-Language header, or null (e.g. only German asked for). */
export function fromAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const wanted = header.split(",").map((part, i) => {
    const [tag, ...params] = part.trim().split(";");
    const q = params.map(p => p.trim()).find(p => p.startsWith("q="));
    return { lang: tag.trim().toLowerCase().split("-")[0], q: q ? Number(q.slice(2)) : 1, i };
  }).filter(w => w.lang && Number.isFinite(w.q) && w.q > 0).sort((a, b) => b.q - a.q || a.i - b.i);
  for (const w of wanted) if (isLocale(w.lang)) return w.lang;
  return null;
}

/** BCP 47 tag for Intl formatting. */
export const intlTag = (l: Locale) => (l === "sv" ? "sv-SE" : "en-GB");
