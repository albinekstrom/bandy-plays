"use server";
import { revalidatePath } from "next/cache";
import { currentAdmin } from "@/lib/auth";
import { writeLineup } from "@/lib/lineupStore";
import { parseLineup, ON_ICE } from "@/lib/lineup";
import { readOnlyTeam } from "@/lib/access";
import { getT } from "@/lib/i18n/server";

export async function saveLineup(v: unknown): Promise<{ ok: boolean; msg?: string }> {
  const t = await getT();
  const me = await currentAdmin();
  if (!me) return { ok: false, msg: t.lineup.onlyAdmin };
  if (await readOnlyTeam(me.team)) return { ok: false, msg: t.access.readOnlyAction };
  const l = parseLineup(v);
  if (!l) return { ok: false, msg: t.lineup.invalid(ON_ICE) };
  await writeLineup(me.team, l);
  revalidatePath("/uppstallning");
  return { ok: true };
}
