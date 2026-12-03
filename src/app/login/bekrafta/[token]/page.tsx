import type { Metadata } from "next";
import Link from "next/link";
import ConfirmForm from "./ConfirmForm";
import { confirmations, CONFIRM_TOKEN_RE } from "@/lib/emails";
import { usersReady, OPERATOR } from "@/lib/users";
import { getT } from "@/lib/i18n/server";
import { shownAs } from "@/lib/clubLogin";
import Gate from "@/components/Gate";
import Icon from "@/components/Icon";

/* The link from the confirmation mail. Opening it changes nothing (a mail scanner may open
   it); only the button's POST confirms the address. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.auth.confirmTitle} · ${t.app.name}`, robots: { index: false, follow: false }, referrer: "same-origin" };
}

export default async function ConfirmPage({ params }: PageProps<"/login/bekrafta/[token]">) {
  const { token } = await params;
  const t = await getT();
  const found = CONFIRM_TOKEN_RE.test(token) ? await confirmations().valid(token) : null;
  const u = await usersReady();
  const a = found ? await u.account(found.name) : null;
  // only a coaches' account confirms an address here: never the team account or the operator
  const p = a && a.role !== "team" && a.role !== OPERATOR ? found : null;
  return (
    <Gate brand={t.app.name}>
      <div className="gate-head">
        <h1>{t.auth.confirmTitle}</h1>
        {/* the address is what he typed: plain text, never through <Rich> */}
        <p className="gate-lead">{p ? t.auth.confirmIntro(p.email, await shownAs(u, p.name)) : t.errors.confirmInvalid}</p>
      </div>
      {p && <ConfirmForm token={token} />}
      <Link className="gate-go" href="/login"><Icon name="left" size={18} />{t.auth.backToLogin}</Link>
    </Gate>
  );
}
