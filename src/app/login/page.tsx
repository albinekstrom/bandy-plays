import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import LoginForm from "./LoginForm";
import { currentUser, devUser } from "@/lib/auth";
import { getT } from "@/lib/i18n/server";
import { usersReady } from "@/lib/users";
import { clubField } from "@/lib/clubLogin";
import { CLUB_COOKIE } from "@/lib/coachNames";
import Gate from "@/components/Gate";
import Icon from "@/components/Icon";
import { ForgetOffline } from "@/components/OfflineKeep";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.auth.loginTitle} · ${t.app.name}` };
}

export default async function LoginPage() {
  if (await devUser()) redirect("/"); // local dev without login (never in a build), if there is an account to be
  const t = await getT();
  const f = await clubField(await usersReady(), (await cookies()).get(CLUB_COOKIE)?.value);
  // signed out (also "Logga ut överallt", or a session that ended): no plays stay kept on the device
  const signedOut = !(await currentUser());
  return (
    <Gate brand={t.app.name}>
      <div className="gate-head">
        <h1>{t.auth.loginTitle}</h1>
        <p className="gate-lead">{t.app.tagline}</p>
      </div>
      <LoginForm clubs={f.clubs} club={f.club} />
      <p className="gate-alt"><Link href="/login/glomt">{t.auth.forgot}</Link></p>
      <p className="gate-new"><span>{t.auth.newHere}</span><Link className="gate-go" href="/demo">{t.auth.tryDemo}<Icon name="right" size={18} /></Link></p>
      {signedOut && <ForgetOffline />}
    </Gate>
  );
}
