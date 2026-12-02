import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { DEFAULT_LOCALE, LOCALE_COOKIE, dictOf, isLocale, type Dict, type Locale } from "./index";

/** This request's locale: the `lang` cookie, else Swedish (the browser's language is not used). */
export const locale = cache(async (): Promise<Locale> => {
  const c = (await cookies()).get(LOCALE_COOKIE)?.value;
  if (isLocale(c)) return c;
  return DEFAULT_LOCALE;
});

/** The dictionary for server components, route handlers and server actions. */
export async function getT(): Promise<Dict> {
  return dictOf(await locale());
}
