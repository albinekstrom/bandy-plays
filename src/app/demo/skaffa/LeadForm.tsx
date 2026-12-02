"use client";
import Link from "next/link";
import { useActionState } from "react";
import { requestTrial, type LeadState } from "./actions";
import { LEAD_MAX } from "@/lib/leads-limits";
import { useT } from "@/lib/i18n/client";

const idle: LeadState = { status: "idle" };

export default function LeadForm() {
  const t = useT();
  const [s, action, pending] = useActionState(requestTrial, idle);
  if (s.status === "ok") return <>
    <p className="msg lead-thanks" role="status">{t.leads.thanks}</p>
    <Link className="btn ghost" href="/demo">{t.demo.back}</Link>
  </>;
  const bad = (f: string) => (s.field === f ? true : undefined);
  return (
    <form action={action} className="gate-form lead-form">
      <label htmlFor="l-name">{t.leads.name}</label>
      <input id="l-name" name="name" className="field" autoComplete="name" maxLength={LEAD_MAX.name} required aria-invalid={bad("name")} />
      {/* club and team side by side where there is room */}
      <div className="lead-pair">
        <div>
          <label htmlFor="l-club">{t.leads.club}</label>
          <input id="l-club" name="club" className="field" autoComplete="organization" maxLength={LEAD_MAX.club} required aria-invalid={bad("club")} />
        </div>
        <div>
          <label htmlFor="l-team">{t.leads.team}</label>
          <input id="l-team" name="team" className="field" placeholder={t.leads.teamHint} maxLength={LEAD_MAX.team} required aria-invalid={bad("team")} />
        </div>
      </div>
      <label htmlFor="l-email">{t.leads.email}</label>
      <input id="l-email" name="email" type="email" className="field" autoComplete="email" maxLength={LEAD_MAX.email} required aria-invalid={bad("email")} />
      <label htmlFor="l-phone">{t.leads.phone}</label>
      <input id="l-phone" name="phone" type="tel" className="field" autoComplete="tel" maxLength={LEAD_MAX.phone} aria-invalid={bad("phone")} />
      <label htmlFor="l-message">{t.leads.message}</label>
      <textarea id="l-message" name="message" className="field" rows={4} maxLength={LEAD_MAX.message} aria-invalid={bad("message")} />
      <div className="lead-hp" aria-hidden="true">
        <label htmlFor="l-web">Website</label>
        <input id="l-web" name="website" tabIndex={-1} autoComplete="off" />
      </div>
      <button className="btn big" type="submit" disabled={pending}>{t.leads.submit}</button>
      <p className="msg" role="alert" aria-live="polite">{s.message}</p>
    </form>
  );
}
