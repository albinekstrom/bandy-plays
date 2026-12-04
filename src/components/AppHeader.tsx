import Link from "next/link";
import Rich from "./Rich";
import type { Dict } from "@/lib/i18n/sv";
import type { Role } from "@/lib/users";

type Tab = "plays" | "lineup" | "settings" | "club";

/* The header of the app's own pages: the team's name as the title, the actions on the right
   (Dela med laget, Nytt spel) and the navigation as a tab row under it, with who is signed in
   (`shown`: his display name, coachNames.ts; letters only, so safe inside <Rich>). `club`:
   he is a club admin (clubadmin.ts), so the club page is a tab too. */
export default function AppHeader({ t, team, me, shown, current, actions, club = false }: {
  t: Dict;
  team: string;
  me: { name: string; role: Role };
  shown: string;
  current: Tab;
  actions?: React.ReactNode;
  club?: boolean;
}) {
  const tabs: [Tab, string, string][] = [
    ["plays", "/", t.home.plays], ["lineup", "/uppstallning", t.home.lineup], ["settings", "/konton", t.home.accounts],
    ...(club ? [["club", "/klubb", t.home.club] as [Tab, string, string]] : []),
  ];
  return (
    <header className="app-head">
      <div className="app-head-row">
        {/* the team name is stored text: always plain, never through <Rich> */}
        <div className="title"><h1>{team}</h1></div>
        {actions && <div className="app-actions">{actions}</div>}
      </div>
      <nav className="tabs" aria-label={t.home.nav}>
        {tabs.map(([id, href, label]) => (
          <Link key={id} className="tab" href={href} aria-current={id === current ? "page" : undefined}>{label}</Link>
        ))}
        {me.role !== "team" && (
          <span className="who"><Rich text={t.home.signedInAs(shown, t.home.roleWord[me.role] ?? me.role)} /></span>
        )}
      </nav>
    </header>
  );
}
