import type { Metadata } from "next";
import Link from "next/link";
import RegisterForm from "./RegisterForm";
import { getT } from "@/lib/i18n/server";
import LangSwitch from "@/components/LangSwitch";
import Rich from "@/components/Rich";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.auth.registerTitle} · ${t.app.name}` };
}

export default async function RegisterPage() {
  const t = await getT();
  return (
    <main className="gate">
      <div className="title"><span className="kicker">{t.auth.registerTitle}</span><h1>{t.app.name}</h1></div>
      <RegisterForm />
      <p className="gate-alt">{t.auth.haveAccount} <Link href="/login">{t.auth.loginTitle}</Link></p>
      <p className="gate-alt"><Rich text={t.auth.readTerms} /></p>
      <LangSwitch />
    </main>
  );
}
