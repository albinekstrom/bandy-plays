import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { usersReady } from "@/lib/users";
import { getT } from "@/lib/i18n/server";
import LangSwitch from "@/components/LangSwitch";
import Rich from "@/components/Rich";
import { setUserRole, logoutEverywhere } from "./actions";
import { randomTeamCode } from "@/lib/teamcode";
import { AddUserForm, ChangePasswordForm, TeamCodeForm, PlayerTools, RemoveMyAccountForm } from "./forms";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.accounts.title} · ${t.app.name}` };
}

export default async function Accounts() {
  const t = await getT();
  const ROLE_NAMES = t.roles;
  const me = await currentUser();
  if (!me) redirect("/login");
  const admin = me.role === "admin";
  const all = admin ? await (await usersReady()).list() : [];
  const admins = all.filter(u => u.role === "admin").length;
  return (
    <main className="page">
      <header className="top">
        <div className="title">
          <Link className="back" href="/">{t.accounts.back}</Link>
          <h1>{t.accounts.title}</h1>
        </div>
      </header>
      <p className="acc-note"><Rich text={t.accounts.signedInAs(me.name.toUpperCase(), ROLE_NAMES[me.role])} /></p>
      {admin && <>
        <section className="acc">
          <h2>{t.accounts.all}</h2>
          <p className="acc-note">{t.accounts.allNote}</p>
          <ul className="acc-rows">
            {all.map(u => (
              <li key={u.name}>
                <span className="acc-name">{u.name.toUpperCase()}{u.name === me.name ? ` ${t.accounts.you}` : ""}</span>
                <form action={setUserRole} className="seg-mini" aria-label={t.accounts.levelFor(u.name)}>
                  <input type="hidden" name="name" value={u.name} />
                  {(["player", "admin"] as const).map(r => (
                    <button key={r} type="submit" name="role" value={r} aria-pressed={u.role === r}
                      disabled={u.role === r || (r === "player" && u.role === "admin" && admins <= 1)}>{ROLE_NAMES[r]}</button>
                  ))}
                </form>
                {u.role === "player" && u.name !== me.name && <PlayerTools name={u.name} />}
              </li>
            ))}
          </ul>
        </section>
        <section className="acc">
          <h2>{t.accounts.addTitle}</h2>
          <AddUserForm />
        </section>
        <section className="acc">
          <h2>{t.accounts.teamCodeTitle}</h2>
          <p className="acc-note">{t.accounts.teamCodeNote}</p>
          <TeamCodeForm suggestion={randomTeamCode()} />
        </section>
      </>}
      <section className="acc">
        <h2>{t.lang.label}</h2>
        <p className="acc-note">{t.accounts.languageNote}</p>
        <LangSwitch />
      </section>
      <section className="acc">
        <h2>{t.accounts.changeTitle}</h2>
        <ChangePasswordForm />
      </section>
      <section className="acc">
        <h2>{t.accounts.logoutAllTitle}</h2>
        <p className="acc-note">{t.accounts.logoutAllNote}</p>
        <form action={logoutEverywhere}><button className="btn ghost" type="submit">{t.accounts.logoutAllTitle}</button></form>
      </section>
      <section className="acc">
        <h2>{t.accounts.removeMineTitle}</h2>
        <p className="acc-note">{t.accounts.removeMineNote}</p>
        <RemoveMyAccountForm lastAdmin={admin && admins <= 1} />
      </section>
    </main>
  );
}
