"use client";
import { useActionState, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { askClubAdmin, buyLicences, openPortal, type ClubResult } from "./actions";
import { CLUB_ROLES } from "@/lib/clubroles";

type Action = (prev: ClubResult, form: FormData) => Promise<ClubResult>;

/* A small form around one of /klubb's server actions: its fields, and the answer under it. */
export function ActForm({ action, className, children }: { action: Action; className?: string; children: React.ReactNode }) {
  const [res, act, pending] = useActionState(action, null);
  return (
    <form action={act} className={className}>
      <fieldset className="club-fs" disabled={pending}>{children}</fieldset>
      {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
    </form>
  );
}

const COUNTRIES = ["SE", "NO", "FI", "DK"];

/* The first purchase: licences per tier, and card (Stripe Checkout) or invoice (the details
   Stripe needs for it: name, address, the address invoices go to, the VAT number). */
export function BuyForm({ unlimited, clubName, cap }: { unlimited: boolean; clubName: string; cap: number | null }) {
  const t = useT();
  const C = t.club;
  const [pay, setPay] = useState<"card" | "invoice">("card");
  const [res, act, pending] = useActionState(buyLicences, null);
  return (
    <form action={act} className="acc-form club-buy">
      <fieldset className="club-fs" disabled={pending}>
        <div className="club-qty">
          <label>{t.premium.name}<input name="premium" type="number" inputMode="numeric" min={0} max={200} defaultValue={1} className="field" /></label>
          <label>{t.premium.unlimitedName}<input name="unlimited" type="number" inputMode="numeric" min={0} max={200} defaultValue={0} className="field" disabled={!unlimited} /></label>
        </div>
        <div className="club-pay" role="radiogroup" aria-label={C.pay}>
          <label><input type="radio" name="pay" value="card" checked={pay === "card"} onChange={() => setPay("card")} />{C.payCard}</label>
          <label><input type="radio" name="pay" value="invoice" checked={pay === "invoice"} onChange={() => setPay("invoice")} />{C.payInvoice}</label>
        </div>
        {pay === "invoice" && <>
          <p className="acc-note">{C.invoiceNote}{cap !== null ? ` ${C.invoiceCap(cap)}` : ""}</p>
          <label>{C.orgName}<input name="org" className="field" defaultValue={clubName} maxLength={120} required autoComplete="organization" /></label>
          <label>{C.invoiceEmail}<input name="email" type="email" className="field" maxLength={254} required autoComplete="email" autoCapitalize="none" spellCheck={false} /></label>
          <label>{C.address}<input name="line1" className="field" maxLength={120} required autoComplete="address-line1" /></label>
          <div className="club-qty">
            <label>{C.postal}<input name="postal" className="field" maxLength={20} required autoComplete="postal-code" /></label>
            <label>{C.city}<input name="city" className="field" maxLength={80} required autoComplete="address-level2" /></label>
          </div>
          <div className="club-qty">
            <label>{C.country}
              <select name="country" className="field" defaultValue="SE" autoComplete="country">{COUNTRIES.map(c => <option key={c} value={c}>{c}</option>)}</select>
            </label>
            <label>{C.vat}<input name="vat" className="field" maxLength={20} autoCapitalize="characters" spellCheck={false} /></label>
          </div>
        </>}
        <button className="btn" type="submit">{C.buy}</button>
      </fieldset>
      {res && <p className={"msg" + (res.ok ? " ok" : "")} role="status">{res.msg}</p>}
    </form>
  );
}

/* Fakturor och betalsätt: the club's Billing Portal. */
export function PortalButton() {
  const t = useT();
  const [res, act, pending] = useActionState(async () => openPortal(), null);
  return (
    <form action={act} className="prem-act">
      <button className="btn ghost" type="submit" disabled={pending}>{t.club.portal}</button>
      {res && <p className="msg" role="status">{res.msg}</p>}
    </form>
  );
}

/* Inställningar: ask to become club admin (role in the club, phone, an optional message). */
export function AskForm() {
  const t = useT();
  const [res, act, pending] = useActionState(askClubAdmin, null);
  if (res?.ok) return <p className="msg ok" role="status">{res.msg}</p>;
  return (
    <form action={act} className="acc-form">
      <div className="club-qty">
        <label>{t.club.role}
          <select name="role" className="field" required defaultValue="">
            <option value="" disabled>–</option>
            {CLUB_ROLES.map(r => <option key={r} value={r}>{t.club.roles[r]}</option>)}
          </select>
        </label>
        <label>{t.club.phone}<input name="phone" type="tel" className="field" required maxLength={30} autoComplete="tel" inputMode="tel" /></label>
      </div>
      <label>{t.club.note}<textarea name="note" className="field club-note" maxLength={500} rows={2} placeholder={t.club.notePlaceholder} /></label>
      <button className="btn" type="submit" disabled={pending}>{t.club.send}</button>
      {res && <p className="msg" role="status">{res.msg}</p>}
    </form>
  );
}
