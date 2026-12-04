"use server";
import { confirmVerification } from "@/lib/clubadmin";
import { clubList } from "@/lib/platformdata";
import { shownAs } from "@/lib/clubLogin";
import { usersReady } from "@/lib/users";
import { clientKey } from "@/lib/ratelimit";
import { clubMails } from "@/lib/mail";
import { getT } from "@/lib/i18n/server";

export type VerifyResult = { ok: boolean; msg: string } | null;

/* The button on the club's verification link (/login/klubb/<token>): uses the token (once,
   VERIFY_DAYS) and approves the request it was sent for. */
export async function confirmClubAdmin(_prev: VerifyResult, form: FormData): Promise<VerifyResult> {
  const t = await getT();
  const r = await confirmVerification(String(form.get("token") ?? ""), await clientKey(), clubMails(t));
  if (!r.ok) return { ok: false, msg: r.limited ? t.errors.tooMany : t.club.verifyInvalid };
  const club = (await clubList()).find(c => c.id === r.request.club)?.name ?? "";
  return { ok: true, msg: t.club.verifyDone(await shownAs(await usersReady(), r.request.name), club) };
}
