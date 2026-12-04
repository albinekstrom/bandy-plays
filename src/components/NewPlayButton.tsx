"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import Icon from "./Icon";

export default function NewPlayButton({ big = false }: { big?: boolean }) {
  const router = useRouter();
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <button className={"btn" + (big ? " big" : "")} type="button" disabled={busy} onClick={async () => {
      setBusy(true);
      const res = await fetch("/api/plays", { method: "POST" });
      if (res.ok) router.push(`/spel/${(await res.json()).id}`);
      else setBusy(false);
    }}><Icon name="plus" />{t.home.newPlay}</button>
  );
}
