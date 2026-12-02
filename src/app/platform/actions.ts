"use server";
/* /platform's server actions. Each checks the platform session itself (currentOperator()):
   an action can be called from anywhere, and the page's check doesn't protect it. */
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { leads } from "@/lib/leads";
import { usersReady, NAME_RE } from "@/lib/users";
import { clientKey } from "@/lib/ratelimit";
import { platformLog } from "@/lib/platformlog";
import {
  PLATFORM_COOKIE, PLATFORM_COOKIE_OPTIONS, PLATFORM_PATH, currentOperator, makePlatformToken, operatorConfig, signIn,
} from "@/lib/platform";
import { getT } from "@/lib/i18n/server";

/** Every failed sign-in takes at least this long, whatever failed (rate limit included). */
const FAIL_MS = 1500;
const until = (t: number) => new Promise(r => setTimeout(r, Math.max(0, t - Date.now())));

export async function platformSignIn(_prev: string | null, form: FormData): Promise<string | null> {
  const started = Date.now();
  const t = await getT();
  const ip = await clientKey();
  const name = String(form.get("name") ?? "").trim().toLowerCase();
  const r = await signIn(
    { name, pass: String(form.get("pass") ?? ""), code: String(form.get("code") ?? ""), ip },
    await usersReady(), operatorConfig(),
  );
  await platformLog().add({ event: "sign-in", name: NAME_RE.test(name) ? name : null, ipHash: ip, detail: r.ok ? { ok: true } : { ok: false, reason: r.why } });
  if (!r.ok) { await until(started + FAIL_MS); return t.platform.failed; } // one message for every reason
  (await cookies()).set(PLATFORM_COOKIE, makePlatformToken(r.name, r.version), PLATFORM_COOKIE_OPTIONS);
  redirect(PLATFORM_PATH);
}

/* Sign-out ends every platform session (session_version bump), not only this browser's. */
export async function platformSignOut() {
  const op = await currentOperator();
  if (op) {
    await (await usersReady()).bump(op.name);
    await platformLog().add({ event: "sign-out", name: op.name, ipHash: await clientKey() });
  }
  (await cookies()).delete({ name: PLATFORM_COOKIE, path: PLATFORM_PATH });
  redirect(PLATFORM_PATH);
}

export async function markHandled(form: FormData) {
  const op = await currentOperator();
  if (!op) return;
  const id = String(form.get("id") ?? "");
  if (!id || id.length > 64) return;
  await leads().markHandled(id);
  await platformLog().add({ event: "lead-handled", name: op.name, ipHash: await clientKey(), detail: { id } });
  revalidatePath(PLATFORM_PATH);
}
