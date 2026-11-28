"use server";
import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { writeLineup } from "@/lib/lineupStore";
import { parseLineup, ON_ICE } from "@/lib/lineup";
import { getT } from "@/lib/i18n/server";

export async function saveLineup(v: unknown): Promise<{ ok: boolean; msg?: string }> {
  const t = await getT();
  if (!(await isAdmin())) return { ok: false, msg: t.lineup.onlyAdmin };
  const l = parseLineup(v);
  if (!l) return { ok: false, msg: t.lineup.invalid(ON_ICE) };
  await writeLineup(l);
  revalidatePath("/uppstallning");
  return { ok: true };
}
