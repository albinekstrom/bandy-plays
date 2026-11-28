import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import LoginForm from "./LoginForm";
import { devUser } from "@/lib/auth";
import { getT } from "@/lib/i18n/server";
import LangSwitch from "@/components/LangSwitch";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.auth.loginTitle} · ${t.app.name}` };
}

export default async function LoginPage() {
  if (await devUser()) redirect("/"); // local dev without login (never in a build), if there is an account to be
  const t = await getT();
  return (
    <main className="gate">
      <div className="title"><h1>{t.app.name}</h1></div>
      <LoginForm />
      <p className="gate-alt">{t.auth.newHere} <Link href="/registrera">{t.auth.createAccount}</Link></p>
      <p className="gate-alt"><Link href="/integritet">{t.auth.privacy}</Link> · <Link href="/villkor">{t.auth.terms}</Link></p>
      <LangSwitch />
    </main>
  );
}
