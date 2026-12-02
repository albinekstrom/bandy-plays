import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import CodeForm from "./CodeForm";
import { PENDING_COOKIE, checkPending } from "@/lib/twofactor";
import { getT } from "@/lib/i18n/server";
import LangSwitch from "@/components/LangSwitch";

/* The second step after the password: a TOTP code or a backup code. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.auth.codeTitle} · ${t.app.name}`, robots: { index: false, follow: false } };
}

export default async function CodePage() {
  if (!checkPending((await cookies()).get(PENDING_COOKIE)?.value)) redirect("/login");
  const t = await getT();
  return (
    <main className="gate">
      <div className="title"><span className="kicker">{t.app.name}</span><h1>{t.auth.codeTitle}</h1></div>
      <p className="gate-alt">{t.auth.codeIntro}</p>
      <CodeForm />
      <p className="gate-alt"><Link href="/login">{t.auth.backToLogin}</Link></p>
      <LangSwitch />
    </main>
  );
}
