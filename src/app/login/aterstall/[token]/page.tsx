import type { Metadata } from "next";
import Link from "next/link";
import ResetForm from "./ResetForm";
import { resets, RESET_TOKEN_RE } from "@/lib/resets";
import { usersReady, TEAM_NAME, OPERATOR } from "@/lib/users";
import { getT } from "@/lib/i18n/server";
import { shownAs } from "@/lib/clubLogin";
import Gate from "@/components/Gate";
import Icon from "@/components/Icon";

/* The link from the reset mail. Opening it changes nothing (a mail scanner may open it);
   only the form's POST uses the token. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.auth.resetTitle} · ${t.app.name}`, robots: { index: false, follow: false }, referrer: "same-origin" };
}

export default async function ResetPage({ params }: PageProps<"/login/aterstall/[token]">) {
  const { token } = await params;
  const t = await getT();
  const name = RESET_TOKEN_RE.test(token) ? await resets().valid(token) : null;
  const u = await usersReady();
  const a = name && name !== TEAM_NAME ? await u.account(name) : null;
  const ok = !!a && a.role !== "team" && a.role !== OPERATOR; // never the operator (/platform)
  const code = ok && !!(await u.twoFactor(name!))?.on;
  return (
    <Gate brand={t.app.name}>
      <div className="gate-head">
        <h1>{t.auth.resetTitle}</h1>
        <p className="gate-lead">{ok ? t.auth.resetIntro(await shownAs(u, name!)) : t.errors.resetInvalid}</p>
      </div>
      {ok
        ? <ResetForm token={token} name={name!} code={code} />
        : <Link className="gate-go" href="/login/glomt">{t.auth.resetAgain}<Icon name="right" size={18} /></Link>}
      <Link className="gate-go" href="/login"><Icon name="left" size={18} />{t.auth.backToLogin}</Link>
    </Gate>
  );
}
