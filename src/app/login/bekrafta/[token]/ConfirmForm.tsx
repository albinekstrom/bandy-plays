"use client";
import { useActionState } from "react";
import { confirmAddress } from "../../actions";
import { useT } from "@/lib/i18n/client";

/* One button: confirming is a POST, so opening the link alone changes nothing. */
export default function ConfirmForm({ token }: { token: string }) {
  const t = useT();
  const [res, action, pending] = useActionState(confirmAddress, null);
  if (res?.ok) return <p className="gate-lead" role="status">{res.msg}</p>;
  return (
    <form action={action} className="gate-form">
      <input type="hidden" name="token" value={token} />
      <button className="btn big" type="submit" disabled={pending}>{t.auth.confirmButton}</button>
      <p className="msg" role="status" aria-live="polite">{res?.msg}</p>
    </form>
  );
}
