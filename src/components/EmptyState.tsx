"use client";
/* An empty list: the app's own rink drawn faintly behind one line of text and at most one action. */
import Rink from "./Rink";
import { DEFAULT_SPORT } from "@/lib/sports";

export default function EmptyState({ title, note, small = false, children }: {
  title: string;
  note?: string;
  small?: boolean;
  children?: React.ReactNode;
}) {
  const s = DEFAULT_SPORT;
  return (
    <div className={"empty-state" + (small ? " sm" : "")}>
      <svg viewBox={`-4 -3 ${s.length + 8} ${s.width + 6}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <Rink portrait={false} sport={s} zone={null} />
      </svg>
      <p>{title}</p>
      {note && <p className="note">{note}</p>}
      {children}
    </div>
  );
}
