"use client";
/* Keeping plays on the device for viewing without network (lib/offline):
   - KeepPlay (the play page): the play just opened is kept.
   - OfflineBar (the start page): refreshes the kept copies silently, says how many there are
     and, for a coach, "Spara alla för offline".
   - ForgetOffline (pages shown to nobody signed in): removes every copy from the device.
   Each also drops the copies of any other account than the one signed in. */
import { useEffect, useState } from "react";
import type { Play } from "@/lib/types";
import type { Role } from "@/lib/users";
import { claim, offlineSupported, readCopies } from "@/lib/offline/db";
import { keepOne, registerOffline, sync, type Known } from "@/lib/offline/sync";
import { lastSaved } from "@/lib/offline/copies";
import { shortWhen } from "@/lib/when";
import { useIntlTag, useT } from "@/lib/i18n/client";
import Icon from "./Icon";
import { load3d } from "./load3d";
import { PLAYER_MODEL } from "@/lib/media";

type Who = { account: string; name: string; role: Role; club: string | null };

/** Load the 3D view's code and the player model now, through the service worker, so they
    are there offline too. */
const warm3d = () => {
  if (!navigator.serviceWorker?.controller) return;
  void load3d().catch(() => {});
  void fetch(PLAYER_MODEL).catch(() => {});
};

export function KeepPlay({ who, play, premium }: { who: Who; play: Play; premium: boolean }) {
  useEffect(() => {
    registerOffline();
    if (!offlineSupported()) return;
    keepOne(who, play, premium).catch(() => {});
    if (premium) warm3d();
    // once per opened play: the copy is the play as the page got it
  }, [play.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export function OfflineBar({ who, premium, list, canSaveAll }: {
  who: Who;
  premium: boolean;
  list: { id: string; updatedAt: string }[];
  canSaveAll: boolean; // a coach: "Spara alla för offline"
}) {
  const t = useT();
  const tag = useIntlTag();
  const [state, setState] = useState<{ count: number; last: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const show = async () => {
    const r = await readCopies().catch(() => null);
    const mine = r?.holder.account === who.account ? r.copies : [];
    setState({ count: mine.length, last: lastSaved(mine) });
  };

  useEffect(() => {
    registerOffline();
    if (!offlineSupported()) return;
    const known: Known = { who, premium, list };
    // after a refresh, or without network: what is kept now
    void sync({ known }).catch(() => {}).finally(() => { void show(); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveAll() {
    setBusy(true);
    setFailed(false);
    const r = await sync({ all: true, known: { who, premium, list } }).catch(() => "error" as const);
    if (r === "ok" && premium) warm3d();
    setFailed(r !== "ok");
    setBusy(false);
    await show();
  }

  if (!state || (!canSaveAll && state.count === 0)) return null;
  return (
    <div className="offline-bar">
      {state.count > 0 && (
        <span className="offline-count">
          <Icon name="save" size={18} />
          {t.offline.count(state.count)}{state.last && <> · {shortWhen(state.last, tag, t.common)}</>}
        </span>
      )}
      {canSaveAll && (
        <button className="btn ghost sm" type="button" onClick={saveAll} disabled={busy}>
          {busy ? t.offline.saving : t.offline.saveAll}
        </button>
      )}
      {failed && <span className="msg" role="status">{t.offline.saveFailed}</span>}
    </div>
  );
}

export function ForgetOffline() {
  useEffect(() => {
    if (offlineSupported()) claim(null).catch(() => {});
  }, []);
  return null;
}
