"use server";
import { leads, validateLead, type LeadField } from "@/lib/leads";
import { gate, clientKey } from "@/lib/ratelimit";
import { getT, locale } from "@/lib/i18n/server";

export type LeadState = { status: "idle" | "ok" | "error"; message?: string; field?: LeadField };

export async function requestTrial(_prev: LeadState, form: FormData): Promise<LeadState> {
  const t = await getT();
  // honeypot: a bot fills the hidden field; answer as if it worked
  if (String(form.get("website") ?? "") !== "") return { status: "ok" };
  const g = await gate([{ key: "lead:ip:" + await clientKey(), limit: 5 }]);
  if (g.wait) return { status: "error", message: t.errors.tooMany };
  const v = validateLead(Object.fromEntries(form), await locale());
  if (!v.ok) return { status: "error", field: v.field, message: t.leads.invalid[v.field] };
  await leads().add(v.lead);
  return { status: "ok" };
}
