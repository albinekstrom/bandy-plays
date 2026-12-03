import Rich from "./Rich";
import type { Dict } from "@/lib/i18n/sv";
import type { Access } from "@/lib/access";

/* The coaches' line about their team's access (access.ts): the trial's last days, payment
   due, or read-only. Nothing otherwise. */
export default function AccessNotice({ t, access, tag }: { t: Dict; access: Access | null; tag: string }) {
  if (!access?.banner) return null;
  const date = access.ends
    ? new Intl.DateTimeFormat(tag, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(access.ends + "T00:00:00Z"))
    : "";
  const text = access.banner === "trial" ? t.access.trialLeft(Math.max(0, access.daysLeft ?? 0), date)
    : access.banner === "due" ? t.access.due(date)
    : t.access.readOnly;
  return <p className={"notice access-notice" + (access.banner === "readOnly" ? " off" : "")} role="status"><Rich text={text} /></p>;
}
