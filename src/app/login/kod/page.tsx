import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import CodeForm from "./CodeForm";
import { PENDING_COOKIE, checkPending } from "@/lib/twofactor";
import { getT } from "@/lib/i18n/server";
import Gate from "@/components/Gate";
import Icon from "@/components/Icon";

/* The second step after the password: a TOTP code or a backup code. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.auth.codeTitle} · ${t.app.name}`, robots: { index: false, follow: false } };
}

export default async function CodePage() {
  if (!checkPending((await cookies()).get(PENDING_COOKIE)?.value)) redirect("/login");
  const t = await getT();
  return (
    <Gate brand={t.app.name}>
      <div className="gate-head">
        <h1>{t.auth.codeTitle}</h1>
        <p className="gate-lead">{t.auth.codeIntro}</p>
      </div>
      <CodeForm />
      <Link className="gate-go" href="/login"><Icon name="left" size={18} />{t.auth.backToLogin}</Link>
    </Gate>
  );
}
