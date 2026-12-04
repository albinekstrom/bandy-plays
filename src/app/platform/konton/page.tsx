import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { currentOperator } from "@/lib/platform";
import { accountList, teamList } from "@/lib/platformdata";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import PlatformTop from "../PlatformTop";
import { accountAction } from "../actions";
import { formats } from "../data";
import { marketing } from "@/lib/marketing";

/* Every account (operator only, else 404), with its teams, role, last sign-in, two-factor
   and lock; log out everywhere, lock, unlock. Above the list: how many coaches want news
   mail (marketing.ts). The operator himself is not listed. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.platform.accounts} · ${t.platform.title}`, robots: { index: false, follow: false } };
}

export default async function Accounts({ searchParams }: PageProps<"/platform/konton">) {
  const op = await currentOperator();
  if (!op) notFound();
  const t = await getT();
  const P = t.platform;
  const f = formats(intlTag(await locale()));
  const raw = (await searchParams).q;
  const q = (Array.isArray(raw) ? raw[0] : raw ?? "").trim().toLowerCase();
  const [all, teams, consents] = await Promise.all([accountList(), teamList(), marketing().count()]);
  const teamName = new Map(teams.map(x => [x.id, x.name]));
  const list = all.filter(a => !q || a.name.includes(q) || a.teams.some(id => teamName.get(id)?.toLowerCase().includes(q)));
  const act = (name: string, what: string, label: string, danger = false) => (
    <form action={accountAction}>
      <input type="hidden" name="name" value={name} /><input type="hidden" name="do" value={what} />
      <button className={"btn ghost sm" + (danger ? " danger" : "")} type="submit">{label}</button>
    </form>
  );
  return (
    <main className="admin wide">
      <PlatformTop t={t} op={op} current="accounts" />
      <form className="pf-filter" action="/platform/konton" method="get">
        <label>{P.searchName}<input name="q" className="field" defaultValue={q} maxLength={60} /></label>
        <button className="btn ghost" type="submit">{P.show}</button>
      </form>
      <p className="gate-alt">{P.marketingCount(consents)}</p>
      {list.length === 0 ? <p className="gate-alt">{P.noAccounts}</p> : (
        <div className="plog-wrap">
          <table className="plog">
            <thead><tr>
              <th>{P.colName}</th><th>{P.colTeamsOf}</th><th>{P.colRole}</th><th>{P.colLastLogin}</th><th>{P.colTwoFactor}</th><th>{P.colState}</th><th />
            </tr></thead>
            <tbody>{list.map(a => (
              <tr key={a.name}>
                <td className="pf-name">{a.name.toUpperCase()}</td>
                <td>{a.teams.map((id, i) => <span key={id}>{i > 0 && ", "}<Link href={`/platform/lag/${encodeURIComponent(id)}`}>{teamName.get(id) ?? id}</Link></span>)}</td>
                <td>{t.roles[a.role as keyof typeof t.roles] ?? a.role}</td>
                <td>{a.lastLogin ? f.when(a.lastLogin) : P.never}</td>
                <td>{a.twoFactor ? P.yes : P.no}</td>
                <td className={a.lockedAt ? "pf-off" : undefined}>{a.lockedAt ? `${P.locked} ${f.day(a.lockedAt)}` : P.active}</td>
                <td><div className="pf-row-acts">
                  {act(a.name, "logout", P.logoutAll)}
                  {a.lockedAt ? act(a.name, "unlock", P.unlock) : act(a.name, "lock", P.lock, true)}
                </div></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </main>
  );
}
