"use client";
/* Pieces of the open demo (/demo): the banner on top, and features that need an account (or,
   in the app, Premium) shown as locked links instead of being hidden. */
import Link from "next/link";
import { useT } from "@/lib/i18n/client";

export const GET_URL = "/demo/skaffa";

/* Over a demo play: that it is a demo, and the three steps to try (play, edit, get it).
   A phone has no edit mode, so its second step says where drawing works. */
export function DemoBanner({ daysLeft }: { daysLeft?: number }) {
  const t = useT();
  return (
    <div className="demo-banner" role="note" aria-label={t.demo.stripAria}>
      <span className="demo-badge">{t.demo.badge}</span>
      {daysLeft !== undefined && <span className="demo-days">{daysLeft > 0 ? t.demo.premiumDays(daysLeft) : t.demo.premiumOver}</span>}
      <ol className="demo-steps">
        <li><span className="tip-n" aria-hidden="true">1</span>{t.demo.strip1}</li>
        <li><span className="tip-n" aria-hidden="true">2</span><span className="wide-only">{t.demo.strip2}</span><span className="phone-only">{t.demo.strip2Phone}</span></li>
        <li><span className="tip-n" aria-hidden="true">3</span><Link className="btn demo-cta" href={GET_URL}>{t.demo.cta}</Link></li>
      </ol>
      <span className="sr-only">{t.demo.banner}</span>
    </div>
  );
}

export function LockIcon() {
  return (
    <svg className="lock" width="12" height="14" viewBox="0 0 12 14" aria-hidden="true">
      <path d="M3 6V4a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <rect x="1" y="6" width="10" height="8" fill="currentColor" />
    </svg>
  );
}

/** A locked feature: a muted button (`btn`) or settings option (`opt`) with a lock, linking to
    where it is got (default: the demo's sign-up; a Premium feature passes /premium and its note). */
export function Locked({ label, kind = "btn", onClick, href = GET_URL, note, aria }: {
  label: string;
  kind?: "btn" | "opt";
  onClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  href?: string;
  note?: string;
  aria?: (label: string) => string;
}) {
  const t = useT();
  const says = note ?? t.demo.locked;
  const ariaLabel = (aria ?? t.demo.lockedAria)(label);
  if (kind === "opt") {
    return (
      <Link className="an-opt locked" href={href} onClick={onClick} aria-label={ariaLabel}>
        <b><LockIcon /> {label}</b><span>{says}</span>
      </Link>
    );
  }
  return (
    <Link className="btn ghost locked" href={href} onClick={onClick} title={says} aria-label={ariaLabel}>
      <LockIcon /> {label}
    </Link>
  );
}
