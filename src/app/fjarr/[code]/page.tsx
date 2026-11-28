import type { Metadata } from "next";
import { notFound } from "next/navigation";
import RemoteControl from "@/components/RemoteControl";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.remote.title} · ${t.app.name}` };
}

export default async function RemotePage({ params }: PageProps<"/fjarr/[code]">) {
  const { code } = await params;
  if (!/^\d{4}$/.test(code)) notFound();
  return <RemoteControl code={code} />;
}
