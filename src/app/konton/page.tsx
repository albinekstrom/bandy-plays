import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { isSuperAdmin } from "@/lib/superadmin";
import { usersReady, TEAM_NAME } from "@/lib/users";
import { invites } from "@/lib/invites";
import { confirmations } from "@/lib/emails";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import LangSwitch from "@/components/LangSwitch";
import AppHeader from "@/components/AppHeader";
import { logoutEverywhere, withdrawInvite } from "./actions";
import { logout } from "../login/actions";
import { ChangePasswordForm, EmailForm, InviteForm, RemoveAccount, TeamNameForm, TwoFactorForm } from "./forms";

/* Inställningar in two groups: "Laget" (trainers, invites, old player accounts, the team's
   name; admins only) and "Mitt konto" (language, password, two-factor, logging out, removing
   the account). Sharing plays with the team is under "Dela med laget" on the home page. */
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
  const email = team ? null : await u.email(me.name);
  const waiting = team ? null : await confirmations().pending(me.name);
  const day = new Intl.DateTimeFormat(intlTag(await locale()), { day: "numeric", month: "short", timeZone: "Europe/Stockholm" });
  return (
    <main className="page">
      <AppHeader t={t} team={teamName} me={me} current="settings"
        actions={superAdmin ? <Link className="btn ghost" href="/admin">{t.admin.open}</Link> : undefined} />
      {admin && (
        <section className="acc-group" aria-labelledby="g-team">
          <h2 id="g-team" className="acc-group-h">{t.accounts.groupTeam}</h2>
          <section className="acc">
            <h3 className="acc-h3">{t.accounts.trainers}</h3>
            <p className="acc-note">{t.accounts.trainersNote(teamName)}</p>
            <ul className="acc-rows">
              {trainers.map(x => (
                <li key={x.name}>
                  <span className="acc-name">{x.name.toUpperCase()}{x.name === me.name ? ` ${t.accounts.you}` : ""}</span>
                  {/* your own account is removed under Mitt konto */}
                  {x.name !== me.name && trainers.length > 1 && <RemoveAccount name={x.name} />}
                </li>
              ))}
            </ul>
          </section>
          <section className="acc">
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
              <h3 className="acc-h3">{t.accounts.oldPlayers}</h3>
              <p className="acc-note">{t.accounts.oldPlayersNote}</p>
              <ul className="acc-rows">
                {players.map(x => (
                  <li key={x.name}>
                    <span className="acc-name">{x.name.toUpperCase()}</span>
                    <RemoveAccount name={x.name} />
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="acc">
            <h3 className="acc-h3">{t.accounts.teamNameTitle}</h3>
            <p className="acc-note">{t.accounts.teamNameNote}</p>
            <TeamNameForm name={teamName} />
          </section>
        </section>
      )}
      <section className="acc-group" aria-labelledby="g-me">
        <h2 id="g-me" className="acc-group-h">{t.accounts.groupMe}</h2>
        {/* the team name is stored text: always plain, never through <Rich> */}
        <p className="acc-note">{t.accounts.signedInAs} <b>{team ? teamName : me.name.toUpperCase()}</b>, {t.home.roleWord[me.role] ?? me.role}</p>
        {team && <p className="acc-note">{t.accounts.teamUserNote}</p>}
        <section className="acc">
          <h3 className="acc-h3">{t.lang.label}</h3>
          <p className="acc-note">{t.accounts.languageNote}</p>
          <LangSwitch />
        </section>
        {!team && (
          <section className="acc">
            <h3 className="acc-h3">{t.accounts.changeTitle}</h3>
            <ChangePasswordForm />
          </section>
        )}
        {!team && (
          <section className="acc">
            <h3 className="acc-h3">{t.accounts.emailTitle}</h3>
            <p className="acc-note">{t.accounts.emailNote}</p>
            <EmailForm email={email?.email ?? null} confirmed={!!email?.confirmed} pending={waiting} />
          </section>
        )}
        {/* trainers turn it on; an account that has it on (whatever its role now) can turn it off */}
        {(admin || tf?.on) && (
          <section className="acc">
            <h3 className="acc-h3">{t.twoFactor.title}</h3>
            <TwoFactorForm on={!!tf?.on} left={tf?.backups ?? 0} />
          </section>
        )}
        <section className="acc">
          <h3 className="acc-h3">{t.home.logout}</h3>
          <div className="code-row">
            <form action={logout}><button className="btn" type="submit">{t.home.logout}</button></form>
            {!team && <form action={logoutEverywhere}><button className="btn ghost" type="submit">{t.accounts.logoutAllTitle}</button></form>}
          </div>
          {!team && <p className="acc-note">{t.accounts.logoutAllNote}</p>}
        </section>
        {/* not the last trainer: the team would be locked out (the store refuses it too) */}
        {!team && !(admin && trainers.length <= 1) && (
          <section className="acc">
            <h3 className="acc-h3">{t.accounts.removeMine}</h3>
            <p className="acc-note">{t.accounts.removeMineNote}</p>
            <RemoveAccount name={me.name} mine />
          </section>
        )}
      </section>
    </main>
  );
}
