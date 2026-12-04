import Link from "next/link";
import type { Dict } from "@/lib/i18n/sv";
import { platformSignOut } from "./actions";

type Tab = "overview" | "clubs" | "accounts" | "log";

/* The head of every signed-in /platform page: title, who, sign-out, and the three pages. */
export default function PlatformTop({ t, op, current, title }: { t: Dict; op: { name: string }; current: Tab | null; title?: string }) {
  const tabs: [Tab, string, string][] = [
    ["overview", "/platform", t.platform.overview], ["clubs", "/platform/klubbar", t.platform.clubs],
    ["accounts", "/platform/konton", t.platform.accounts], ["log", "/platform/logg", t.platform.log],
  ];
  return (
    <header className="app-head">
      <div className="platform-top">
        <div className="title"><h1>{title ?? t.platform.title}</h1><span className="acc-note">{t.platform.signedInAs(op.name.toUpperCase())}</span></div>
        <form action={platformSignOut}><button className="btn ghost" type="submit">{t.platform.signOut}</button></form>
      </div>
      <nav className="tabs" aria-label={t.platform.nav}>
        {tabs.map(([id, href, label]) => (
          <Link key={id} className="tab" href={href} aria-current={id === current ? "page" : undefined}>{label}</Link>
        ))}
      </nav>
    </header>
  );
}
