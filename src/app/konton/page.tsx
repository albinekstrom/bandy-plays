import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { isSuperAdmin } from "@/lib/superadmin";
import { usersReady, TEAM_NAME } from "@/lib/users";
import { invites } from "@/lib/invites";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import LangSwitch from "@/components/LangSwitch";
import { logoutEverywhere, withdrawInvite } from "./actions";
import { logout } from "../login/actions";
import { ChangePasswordForm, InviteForm, RemovePlayer, TeamNameForm, TwoFactorForm } from "./forms";

/* Inställningar: the team's trainers (all admins) and invites, the team's name, language,
   password, two-factor and logging out. Sharing plays with the team is under "Dela" on the home page. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.accounts.title} · ${t.app.name}` };
}

export default async function Settings() {
  const t = await getT();
  const me = await currentUser();
  if (!me) redirect("/login");
  const admin = me.role === "admin";
  const team = me.role === "team";
  const u = await usersReady();
  const all = admin ? (await u.list()).filter(x => x.name !== TEAM_NAME) : [];
  const trainers = all.filter(x => x.role === "admin");
  const players = all.filter(x => x.role === "player"); // from before everyone was a trainer
  const pending = admin ? await invites().pending() : [];
  const teamName = (await u.teamName()) ?? t.app.club;
  const superAdmin = await isSuperAdmin();
  const tf = team ? null : await u.twoFactor(me.name);
  const day = new Intl.DateTimeFormat(intlTag(await locale()), { day: "numeric", month: "short", timeZone: "Europe/Stockholm" });
  return (
    <main className="page">
      <header className="top">
        <div className="title">
          <Link className="back" href="/">{team ? t.editor.teamPlays : t.accounts.back}</Link>
          <h1>{t.accounts.title}</h1>
        </div>
        {superAdmin && <div className="bar"><Link className="btn ghost" href="/admin">{t.admin.title}</Link></div>}
      </header>
      {/* the team name is stored text: always plain, never through <Rich> */}
      <p className="acc-note">{t.accounts.signedInAs} <b>{team ? teamName : me.name.toUpperCase()}</b> · {t.roles[me.role]}</p>
      {admin && <>
        <section className="acc">
          <h2>{t.accounts.trainers}</h2>
          <p className="acc-note">{t.accounts.trainersNote(teamName)}</p>
          <ul className="acc-rows">
            {trainers.map(x => (
              <li key={x.name}><span className="acc-name">{x.name.toUpperCase()}{x.name === me.name ? ` ${t.accounts.you}` : ""}</span></li>
            ))}
          </ul>
          <h3 className="acc-h3">{t.invite.heading}</h3>
          <p className="acc-note">{t.invite.note}</p>
          <InviteForm />
          {pending.length > 0 && (
            <ul className="acc-rows">
              {pending.map(i => (
                <li key={i.id}>
                  <span className="acc-note">{t.invite.pending(i.createdBy.toUpperCase(), day.format(new Date(i.expiresAt)))}</span>
                  <form action={withdrawInvite}>
                    <input type="hidden" name="id" value={i.id} />
                    <button className="btn ghost sm" type="submit">{t.invite.withdraw}</button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </section>
        {players.length > 0 && (
          <section className="acc">
            <h2>{t.accounts.oldPlayers}</h2>
            <p className="acc-note">{t.accounts.oldPlayersNote}</p>
            <ul className="acc-rows">
              {players.map(x => (
                <li key={x.name}>
                  <span className="acc-name">{x.name.toUpperCase()}</span>
                  <RemovePlayer name={x.name} />
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="acc">
          <h2>{t.accounts.teamNameTitle}</h2>
          <p className="acc-note">{t.accounts.teamNameNote}</p>
          <TeamNameForm name={teamName} />
        </section>
      </>}
      <section className="acc">
        <h2>{t.lang.label}</h2>
        <p className="acc-note">{t.accounts.languageNote}</p>
        <LangSwitch />
      </section>
      {team && <p className="acc-note">{t.accounts.teamUserNote}</p>}
      {!team && (
        <section className="acc">
          <h2>{t.accounts.changeTitle}</h2>
          <ChangePasswordForm />
        </section>
      )}
      {/* trainers turn it on; an account that has it on (whatever its role now) can turn it off */}
      {(admin || tf?.on) && (
        <section className="acc">
          <h2>{t.twoFactor.title}</h2>
          <TwoFactorForm on={!!tf?.on} left={tf?.backups ?? 0} />
        </section>
      )}
      <section className="acc">
        <h2>{t.home.logout}</h2>
        <div className="code-row">
          <form action={logout}><button className="btn" type="submit">{t.home.logout}</button></form>
          {!team && <form action={logoutEverywhere}><button className="btn ghost" type="submit">{t.accounts.logoutAllTitle}</button></form>}
        </div>
        {!team && <p className="acc-note">{t.accounts.logoutAllNote}</p>}
      </section>
    </main>
  );
}
