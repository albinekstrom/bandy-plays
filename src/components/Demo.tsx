"use client";
/* Pieces of the open demo (/demo): the banner on top, and features that are part of the
   trial shown as locked links to /demo/skaffa instead of being hidden. */
import Link from "next/link";
import { useT } from "@/lib/i18n/client";

export const GET_URL = "/demo/skaffa";

export function DemoBanner() {
  const t = useT();
  return (
    <div className="demo-banner" role="note">
      <span className="demo-badge">{t.demo.badge}</span>
      <span className="demo-text">{t.demo.banner}</span>
      <Link className="btn demo-cta" href={GET_URL}>{t.demo.cta}</Link>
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

/** A feature that comes with the trial: a muted button (`btn`) or settings option (`opt`) with a lock, linking to the sign-up. */
export function Locked({ label, kind = "btn", onClick }: {
  label: string;
  kind?: "btn" | "opt";
  onClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}) {
  const t = useT();
  if (kind === "opt") {
    return (
      <Link className="an-opt locked" href={GET_URL} onClick={onClick} aria-label={t.demo.lockedAria(label)}>
        <b><LockIcon /> {label}</b><span>{t.demo.locked}</span>
      </Link>
    );
  }
  return (
    <Link className="btn ghost locked" href={GET_URL} onClick={onClick} title={t.demo.locked} aria-label={t.demo.lockedAria(label)}>
      <LockIcon /> {label}
    </Link>
  );
}
