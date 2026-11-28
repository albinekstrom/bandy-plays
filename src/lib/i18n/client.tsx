"use client";
/* The locale for client components. The server picks it (root layout); the dictionaries
   hold functions (plurals, interpolation) that can't cross the server/client boundary,
   so only the locale travels and the dictionary is looked up here. */
import { createContext, useContext, useMemo } from "react";
import { dictOf, intlTag, type Dict, type Locale } from "./index";

const Ctx = createContext<Locale>("sv");

export function I18nProvider({ locale, children }: { locale: Locale; children: React.ReactNode }) {
  return <Ctx.Provider value={locale}>{children}</Ctx.Provider>;
}

export const useLocale = (): Locale => useContext(Ctx);

/** The dictionary for the current locale. */
export function useT(): Dict {
  const l = useContext(Ctx);
  return useMemo(() => dictOf(l), [l]);
}

export function useIntlTag() {
  return intlTag(useContext(Ctx));
}
