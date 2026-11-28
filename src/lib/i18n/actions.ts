"use server";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, isLocale } from "./index";

/** The language switcher: remember the choice for a year (the client refreshes afterwards). */
export async function setLocale(next: string) {
  if (!isLocale(next)) return;
  (await cookies()).set(LOCALE_COOKIE, next, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
}
