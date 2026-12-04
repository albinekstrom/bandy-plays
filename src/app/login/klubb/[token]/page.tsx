import type { Metadata } from "next";
import ConfirmClubForm from "./ConfirmClubForm";
import { verificationInfo } from "@/lib/clubadmin";
import { clubList } from "@/lib/platformdata";
import { usersReady } from "@/lib/users";
import { shownAs } from "@/lib/clubLogin";
import { getT } from "@/lib/i18n/server";
import Gate from "@/components/Gate";

/* The link the operator mails to a club's official address (clubadmin.ts sendVerification).
   Public (under /login: no session). Opening it changes nothing; only the button's POST uses
   the token and approves the request. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.club.verifyTitle} · ${t.app.name}`, robots: { index: false, follow: false }, referrer: "same-origin" };
}

export default async function ConfirmClubPage({ params }: PageProps<"/login/klubb/[token]">) {
  const { token } = await params;
  const t = await getT();
  const info = await verificationInfo(token);
  const club = info ? (await clubList()).find(c => c.id === info.request.club)?.name ?? "" : "";
  const name = info ? await shownAs(await usersReady(), info.request.name) : "";
  return (
    <Gate brand={t.app.name}>
      <div className="gate-head">
        <h1>{t.club.verifyTitle}</h1>
        {/* the club's and coach's names are stored text: plain, never through <Rich> */}
        <p className="gate-lead">{info ? t.club.verifyIntro(name, club) : t.club.verifyInvalid}</p>
      </div>
      {info && <ConfirmClubForm token={token} />}
    </Gate>
  );
}
