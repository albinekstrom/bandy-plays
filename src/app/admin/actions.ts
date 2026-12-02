"use server";
import { revalidatePath } from "next/cache";
import { leads } from "@/lib/leads";
import { isSuperAdmin } from "@/lib/superadmin";

export async function markHandled(form: FormData) {
  if (!(await isSuperAdmin())) return;
  const id = String(form.get("id") ?? "");
  if (!id || id.length > 64) return;
  await leads().markHandled(id);
  revalidatePath("/admin");
}
