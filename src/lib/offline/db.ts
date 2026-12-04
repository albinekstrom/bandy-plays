/* The device's offline copies in IndexedDB (browser only). Two stores: `copies` (one per play,
   keyed account#id) and `holders` (the account they belong to). The rules are in copies.ts. */
import { copyKey, copyOf, foreign, type Copy, type Holder } from "./copies";
import type { Play } from "../types";

const DB = "lovtac-offline";
const COPIES = "copies";
const HOLDERS = "holders";

export const offlineSupported = () => typeof indexedDB !== "undefined";

let opening: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(COPIES)) d.createObjectStore(COPIES, { keyPath: "key" }).createIndex("account", "account");
      if (!d.objectStoreNames.contains(HOLDERS)) d.createObjectStore(HOLDERS, { keyPath: "account" });
    };
    req.onsuccess = () => {
      const d = req.result;
      d.onversionchange = () => { d.close(); opening = null; };
      resolve(d);
    };
    req.onerror = () => { opening = null; reject(req.error); };
  });
  return opening;
}

const done = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = tx.onabort = () => reject(tx.error);
});
const all = <T,>(req: IDBRequest<T[]>) => new Promise<T[]>((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

/** Keep only `account`'s copies on this device (null: nobody is signed in, so none). */
export async function claim(account: string | null): Promise<void> {
  const d = await db();
  const tx = d.transaction([COPIES, HOLDERS], "readwrite");
  const copies = tx.objectStore(COPIES), holders = tx.objectStore(HOLDERS);
  const [cs, hs] = await Promise.all([all<Copy>(copies.getAll()), all<Holder>(holders.getAll())]);
  for (const k of foreign(cs, account)) copies.delete(k);
  for (const k of foreign(hs, account)) holders.delete(k);
  await done(tx);
}

/** The account whose copies are here, and its copies (newest play change first). */
export async function readCopies(): Promise<{ holder: Holder; copies: Copy[] } | null> {
  const d = await db();
  const tx = d.transaction([COPIES, HOLDERS], "readonly");
  const [hs, cs] = await Promise.all([all<Holder>(tx.objectStore(HOLDERS).getAll()), all<Copy>(tx.objectStore(COPIES).getAll())]);
  const holder = hs[0];
  if (!holder) return null;
  const copies = cs.filter(c => c.account === holder.account).sort((a, b) => b.play.updatedAt.localeCompare(a.play.updatedAt));
  return { holder, copies };
}

/** Save plays for `holder` (whose copies alone stay on the device) and drop `drop`. */
export async function store(holder: Holder, plays: Play[], premium: boolean, drop: string[] = []): Promise<void> {
  await claim(holder.account);
  const d = await db();
  const tx = d.transaction([COPIES, HOLDERS], "readwrite");
  const copies = tx.objectStore(COPIES);
  tx.objectStore(HOLDERS).put(holder);
  const now = new Date();
  for (const p of plays) copies.put(copyOf(holder.account, p, premium, now));
  for (const id of drop) copies.delete(copyKey(holder.account, id));
  await done(tx);
}
