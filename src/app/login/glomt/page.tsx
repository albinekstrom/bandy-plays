import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import ForgotForm from "./ForgotForm";
import { getT } from "@/lib/i18n/server";
import { usersReady } from "@/lib/users";
import { clubField } from "@/lib/clubLogin";
import { CLUB_COOKIE } from "@/lib/coachNames";
import Gate from "@/components/Gate";
import Icon from "@/components/Icon";

/* "Glömt lösenordet?": club and name, or an address; a link goes to the confirmed address on the account. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.auth.forgotTitle} · ${t.app.name}`, robots: { index: false, follow: false }, referrer: "same-origin" };
}

export default async function ForgotPage() {
  const t = await getT();
  const f = await clubField(await usersReady(), (await cookies()).get(CLUB_COOKIE)?.value);
  return (
    <Gate brand={t.app.name}>
      <div className="gate-head">
        <h1>{t.auth.forgotTitle}</h1>
        <p className="gate-lead">{t.auth.forgotIntro}</p>
      </div>
      <ForgotForm clubs={f.clubs} club={f.club} />
      <Link className="gate-go" href="/login"><Icon name="left" size={18} />{t.auth.backToLogin}</Link>
    </Gate>
  );
}
