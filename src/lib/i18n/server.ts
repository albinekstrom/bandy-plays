import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { DEFAULT_LOCALE, LOCALE_COOKIE, dictOf, fromAcceptLanguage, isLocale, type Dict, type Locale } from "./index";

/** This request's locale: the `lang` cookie, else Accept-Language, else Swedish. */
export const locale = cache(async (): Promise<Locale> => {
  const c = (await cookies()).get(LOCALE_COOKIE)?.value;
  if (isLocale(c)) return c;
  return fromAcceptLanguage((await headers()).get("accept-language")) ?? DEFAULT_LOCALE;
});

/** The dictionary for server components, route handlers and server actions. */
export async function getT(): Promise<Dict> {
  return dictOf(await locale());
}
