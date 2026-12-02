"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import Icon from "./Icon";

export default function CodeEntry() {
  const router = useRouter();
  const t = useT();
  const [code, setCode] = useState("");
  return (
    <form className="gate-form" onSubmit={e => { e.preventDefault(); if (/^\d{4}$/.test(code)) router.push(`/fjarr/${code}`); }}>
      <label htmlFor="code">{t.remote.codeLabel}</label>
      <div className="row">
        <input id="code" inputMode="numeric" pattern="\d{4}" maxLength={4} autoComplete="off" autoFocus
          value={code} onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))} />
        <button className="btn icon-only" type="submit" aria-label={t.remote.connect} disabled={code.length !== 4}><Icon name="right" size={24} /></button>
      </div>
    </form>
  );
}
