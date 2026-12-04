/* Offline copies (issue #64): plays kept on the device so they can be watched without network.
   The pure rules; the storage is db.ts (IndexedDB), the syncing sync.ts.

   - A copy belongs to one account: the user in his team (`accountOf`). Only one account's copies
     are ever on a device: whenever a page learns who is signed in (or that nobody is), the other
     accounts' copies are removed (`foreign`), so signing out, "Logga ut överallt", a session that
     ended elsewhere or another account's sign-in clears them.
   - A copy keeps what the team's plan gave when it was saved (`premium`): offline never unlocks
     more than that.
   - A refresh replaces each copy with the server's version and drops the plays the account may no
     longer see; after "Spara alla för offline" (`all`) it also adds the team's new plays. */
import type { Play } from "../types";
import type { Role } from "../users";

/** One saved play. */
export interface Copy {
  key: string;      // copyKey(account, id)
  account: string;
  id: string;
  play: Play;       // as the account may see it (never its share link)
  savedAt: string;  // ISO time of the copy
  premium: boolean; // the team's plan had Premium then
}

/** The account the copies belong to, and what the offline page needs to know of it. */
export interface Holder {
  account: string;
  name: string;
  role: Role;
  club: string | null; // the team's name, for the list's title and the 3D boards
  all: boolean;        // "Spara alla för offline": keep every play the account can see
}

/** The server's answer to /api/offline. */
export interface OfflineBatch {
  account: string;
  name: string;
  role: Role;
  club: string | null;
  premium: boolean;
  plays: Play[];
}

/** Whose copies: the user within his team (a name is unique, but a copy is a team's play). */
export const accountOf = (me: { name: string; team: string }) => `${me.team}/${me.name}`;

export const copyKey = (account: string, id: string) => `${account}#${id}`;

/** The keys (of copies or holders) that belong to another account than `account`; all of them
    when nobody is signed in (null). */
export function foreign(rows: { key?: string; account: string }[], account: string | null): string[] {
  return rows.filter(r => r.account !== account).map(r => r.key ?? r.account);
}

/** What a refresh changes: `saved` are the ids kept now, `fresh` the ids the server sent for
    them (or, with `all`, every play the account can see). */
export function refreshPlan(saved: string[], fresh: string[], all: boolean): { put: string[]; drop: string[] } {
  const have = new Set(saved), got = new Set(fresh);
  return {
    put: fresh.filter(id => all || have.has(id)),
    drop: saved.filter(id => !got.has(id)),
  };
}

/** A refresh where the page already has the list of plays the account can see, with their last
    change (the start page): fetch only the copies that changed (and, with `all`, the new plays);
    drop those no longer in the list. */
export function staleOf(saved: { id: string; updatedAt: string }[], list: { id: string; updatedAt: string }[], all: boolean): { fetch: string[]; drop: string[] } {
  const have = new Map(saved.map(c => [c.id, c.updatedAt]));
  const seen = new Set(list.map(p => p.id));
  return {
    fetch: list.filter(p => (all || have.has(p.id)) && have.get(p.id) !== p.updatedAt).map(p => p.id),
    drop: saved.filter(c => !seen.has(c.id)).map(c => c.id),
  };
}

/** A play as it is kept: never with its share link (a no-login link to the play). */
export function copyOf(account: string, play: Play, premium: boolean, now: Date = new Date()): Copy {
  return { key: copyKey(account, play.id), account, id: play.id, play: { ...play, shareToken: null }, savedAt: now.toISOString(), premium };
}

/** What the offline page shows for the address it stands in for: a play, its presentation, or
    the list (the start page and anything else). */
export type OfflineView = { kind: "list" } | { kind: "play"; id: string; present: boolean };

export function viewOf(path: string): OfflineView {
  const m = /^\/(spel|presentera)\/([^/]+)\/?$/.exec(path);
  if (!m) return { kind: "list" };
  let id: string;
  try { id = decodeURIComponent(m[2]); } catch { return { kind: "list" }; }
  return { kind: "play", id, present: m[1] === "presentera" };
}

/** Presentation offline: only for a coach, and only if the copy was saved with Premium. */
export const mayPresent = (role: Role, copy: Pick<Copy, "premium">) => role === "admin" && copy.premium;

/** The newest copy's time, for "12 spel sparade · i dag 14:32". */
export function lastSaved(copies: Pick<Copy, "savedAt">[]): string | null {
  return copies.reduce<string | null>((a, c) => (a === null || c.savedAt > a ? c.savedAt : a), null);
}
