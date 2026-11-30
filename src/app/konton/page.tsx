import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { headers } from "next/headers";
import QRCode from "qrcode";
import { usersReady, TEAM_NAME } from "@/lib/users";
import { getT } from "@/lib/i18n/server";
import LangSwitch from "@/components/LangSwitch";
import Rich from "@/components/Rich";
import { setUserRole, logoutEverywhere } from "./actions";
import { randomTeamCode } from "@/lib/teamcode";
import { AddUserForm, ChangePasswordForm, TeamCodeForm, PlayerTools, RemoveMyAccountForm, TeamLoginForm } from "./forms";

/** The team link for this site, when the team login is open. */
async function teamUrl(): Promise<string | null> {
  const u = await usersReady();
  const token = await u.teamLink();
  if (!token || (await u.account(TEAM_NAME))?.role !== "team") return null;
  const h = await headers();
  const first = (v: string) => v.split(",")[0].trim();
  const host = first(h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000");
  const proto = first(h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https"));
  return `${proto}://${host}/lag/${token}`;
}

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
  const team = me.role === "team";
  const url = admin ? await teamUrl() : null;
  const qr = url ? await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) : null;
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
                {u.role === "team" ? <span className="acc-note">{t.accounts.teamAccount}</span> :
                <form action={setUserRole} className="seg-mini" aria-label={t.accounts.levelFor(u.name)}>
                  <input type="hidden" name="name" value={u.name} />
                  {(["player", "admin"] as const).map(r => (
                    <button key={r} type="submit" name="role" value={r} aria-pressed={u.role === r}
                      disabled={u.role === r || (r === "player" && u.role === "admin" && admins <= 1)}>{ROLE_NAMES[r]}</button>
                  ))}
                </form>}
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
          <h2>{t.accounts.teamTitle}</h2>
          <p className="acc-note">{t.accounts.teamNote(TEAM_NAME.toUpperCase())}</p>
          <TeamLoginForm url={url} qr={qr} />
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
      {team && <p className="acc-note">{t.accounts.teamUserNote}</p>}
      {!team && <>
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
      </>}
    </main>
  );
}
