import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { usersReady, TEAM_NAME, OPERATOR } from "@/lib/users";
import { invites } from "@/lib/invites";
import { confirmations } from "@/lib/emails";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import LangSwitch from "@/components/LangSwitch";
import AppHeader from "@/components/AppHeader";
import Icon from "@/components/Icon";
import { premiumState } from "@/components/PremiumNotice";
import { teamPremium } from "@/lib/access";
import { logoutEverywhere, withdrawInvite } from "./actions";
import { logout } from "../login/actions";
import { marketing } from "@/lib/marketing";
import { ChangePasswordForm, DisplayNameForm, EmailForm, InviteForm, MarketingForm, RemoveAccount, TeamNameForm, TwoFactorForm } from "./forms";
import { shownNames } from "@/lib/clubLogin";
import { clubs } from "@/lib/clubs";
import { clubOfTeam } from "@/lib/clubadmin";
import { AskForm } from "../klubb/forms";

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
  // his team's members; never a team account or the operator (/platform): neither is one of the team's people
  const all = admin ? (await u.members(me.team)).filter(x => x.name !== TEAM_NAME && x.role !== "team" && x.role !== OPERATOR) : [];
  const trainers = all.filter(x => x.role === "admin");
  const players = all.filter(x => x.role === "player"); // from before everyone was a trainer
  const pending = admin ? await invites().pending(me.team) : [];
  const teamName = (await u.teamName(me.team)) ?? t.app.club;
  const tf = team ? null : await u.twoFactor(me.name);
  const email = team ? null : await u.email(me.name);
  const waiting = team ? null : await confirmations().pending(me.name);
  const consent = team ? null : await marketing().consent(me.name);
  // display names (coachNames.ts) of everyone shown here
  const shown = await shownNames(u, [me.name, ...all.map(x => x.name), ...pending.map(i => i.createdBy)]);
  const clubId = team ? null : (await u.team(me.team))?.clubId;
  const clubName = (clubId && (await u.loginClubs()).find(c => c.id === clubId)?.name) || teamName;
  const day = new Intl.DateTimeFormat(intlTag(await locale()), { day: "numeric", month: "short", timeZone: "Europe/Stockholm" });
  const premium = admin ? await teamPremium(me.team) : null;
  // the club (#60): his club's admin, or the request to become one (a confirmed address first)
  const club = admin ? await clubOfTeam(me.team, u) : null;
  const clubAdmin = !!club && (await clubs().isAdmin(club.id, me.name));
  const asked = club && !clubAdmin ? (await clubs().requests({ club: club.id, name: me.name, status: "pending" }))[0] ?? null : null;
  const long = new Intl.DateTimeFormat(intlTag(await locale()), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); // a plan's date as it is
  return (
    <main className="page">
      <AppHeader t={t} team={teamName} me={me} shown={shown.get(me.name)!} current="settings" club={clubAdmin} />
      {admin && (
        <section className="acc-group" aria-labelledby="g-team">
          <h2 id="g-team" className="acc-group-h">{t.accounts.groupTeam}</h2>
          <section className="acc">
            <h3 className="acc-h3">{t.accounts.trainers}</h3>
            <p className="acc-note">{t.accounts.trainersNote(teamName)}</p>
            <ul className="acc-rows">
              {trainers.map(x => (
                <li key={x.name}>
                  <span className="acc-name">{shown.get(x.name)}{x.name === me.name ? ` ${t.accounts.you}` : ""}</span>
                  {/* your own account is removed under Mitt konto */}
                  {x.name !== me.name && trainers.length > 1 && <RemoveAccount name={x.name} shown={shown.get(x.name)!} />}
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
                    <span className="acc-note">{t.invite.pending(shown.get(i.createdBy)!, day.format(new Date(i.expiresAt)))}</span>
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
                    <span className="acc-name">{shown.get(x.name)}</span>
                    <RemoveAccount name={x.name} shown={shown.get(x.name)!} />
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
          <section className="acc">
            <h3 className="acc-h3">{t.premium.settingsTitle}</h3>
            <p className="acc-note">{premium && premiumState(t, premium, d => long.format(new Date(d + "T00:00:00Z")))}</p>
            <Link className="gate-go" href="/premium">{t.premium.settingsLink}<Icon name="right" size={18} /></Link>
          </section>
          {club && (
            <section className="acc" id="klubb">
              <h3 className="acc-h3">{t.club.requestTitle}</h3>
              <p className="acc-note">{t.club.requestNote}</p>
              {clubAdmin ? <>
                <p className="acc-note">{t.club.isAdmin}</p>
                <Link className="gate-go" href="/klubb">{t.club.open}<Icon name="right" size={18} /></Link>
              </> : asked ? <p className="acc-note">{t.club.pendingSince(day.format(new Date(asked.createdAt)))}</p>
                : !email?.confirmed ? <p className="acc-note">{t.club.needEmail}</p>
                : <AskForm />}
            </section>
          )}
        </section>
      )}
      <section className="acc-group" aria-labelledby="g-me">
        <h2 id="g-me" className="acc-group-h">{t.accounts.groupMe}</h2>
        {/* the team name is stored text: always plain, never through <Rich> */}
        <p className="acc-note">{t.accounts.signedInAs} <b>{team ? teamName : shown.get(me.name)}</b>, {t.home.roleWord[me.role] ?? me.role}</p>
        {team && <p className="acc-note">{t.accounts.teamUserNote}</p>}
        <section className="acc">
          <h3 className="acc-h3">{t.lang.label}</h3>
          <p className="acc-note">{t.accounts.languageNote}</p>
          <LangSwitch />
        </section>
        {!team && (
          <section className="acc">
            <h3 className="acc-h3">{t.accounts.displayTitle}</h3>
            <p className="acc-note">{t.accounts.displayNote(clubName)}</p>
            <DisplayNameForm name={shown.get(me.name)!} />
          </section>
        )}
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
        {!team && (
          <section className="acc">
            <h3 className="acc-h3">{t.marketing.title}</h3>
            <MarketingForm on={!!consent} />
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
            <RemoveAccount name={me.name} shown={shown.get(me.name)!} mine />
          </section>
        )}
      </section>
    </main>
  );
}
