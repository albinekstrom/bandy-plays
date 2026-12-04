import Rich from "./Rich";
import type { Dict } from "@/lib/i18n/sv";
import type { Premium } from "@/lib/access";

/** The team's plan in one sentence (/premium, Inställningar). */
export function premiumState(t: Dict, p: Premium, date: (d: string) => string) {
  const S = t.premium.state;
  if (!p.premium) return S.basic;
  switch (p.status) {
    case "cancelled": return S.cancelled(date(p.ends!));
    case "past_due": return S.pastDue(date(p.ends!));
    case "gift": return p.ends ? S.giftUntil(date(p.ends)) : S.gift;
    case "trial": return S.trial(date(p.ends!));
    default: return S.premium(p.tier === "premium_unlimited" ? t.premium.unlimitedName : t.premium.name);
  }
}

/* The coaches' line about Premium (access.ts): a failed payment within its grace, or a trial's
   last days. Nothing otherwise: the free tier needs no notice. */
export default function PremiumNotice({ t, premium, tag }: { t: Dict; premium: Premium | null; tag: string }) {
  if (!premium?.notice || !premium.ends) return null;
  const date = new Intl.DateTimeFormat(tag, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(premium.ends + "T00:00:00Z"));
  const text = premium.notice === "pastDue" ? t.premium.pastDue(date) : t.premium.trialLeft(Math.max(0, premium.daysLeft ?? 0), date);
  return <p className="notice" role="status"><Rich text={text} /></p>;
}
