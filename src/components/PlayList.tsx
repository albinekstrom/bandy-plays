"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import PlayMenu from "./PlayMenu";
import { MAX_TAGS, MAX_TAG_LEN, cleanTags } from "@/lib/tags";
import { useT } from "@/lib/i18n/client";
import Icon from "./Icon";

interface Item { id: string; name: string; date: string; tags?: string[] } // date "" = not shown (the team login)
const lc = (s: string) => s.toLocaleLowerCase("sv");

export default function PlayList({ plays, canEdit = false }: { plays: Item[]; canEdit?: boolean }) {
  const t = useT();
  const SUGGESTED_TAGS = t.list.suggestedTags;
  const [over, setOver] = useState<Record<string, string[]>>({});
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string[]>([]); // lower-cased
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");

  const tagsOf = (p: Item) => over[p.id] ?? p.tags ?? [];

  const inUse = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of plays) for (const t of over[p.id] ?? p.tags ?? []) if (!m.has(lc(t))) m.set(lc(t), t);
    return [...m].sort((a, b) => a[1].localeCompare(b[1], "sv"));
  }, [plays, over]);

  const activeSel = sel.filter(s => inUse.some(([k]) => k === s));
  const needle = lc(q.trim());
  const shown = plays.filter(p => {
    if (needle && !lc(p.name).includes(needle)) return false;
    const mine = tagsOf(p).map(lc);
    return activeSel.every(s => mine.includes(s));
  });

  async function save(id: string, next: string[]) {
    const prev = over[id];
    const clean = cleanTags(next);
    setOver(o => ({ ...o, [id]: clean }));
    setErr("");
    try {
      const r = await fetch(`/api/plays/${id}/tags`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ tags: clean }) });
      if (!r.ok) throw new Error();
    } catch {
      setOver(o => { const n = { ...o }; if (prev) n[id] = prev; else delete n[id]; return n; });
      setErr(t.list.saveTagsFailed);
    }
  }

  function toggle(p: Item, tag: string) {
    const cur = tagsOf(p);
    const has = cur.some(x => lc(x) === lc(tag));
    if (!has && cur.length >= MAX_TAGS) { setErr(t.list.maxTags(MAX_TAGS)); return; }
    save(p.id, has ? cur.filter(x => lc(x) !== lc(tag)) : [...cur, tag]);
  }
  function add(p: Item) {
    const tag = draft.trim();
    if (!tag) return;
    const cur = tagsOf(p);
    if (cur.length < MAX_TAGS || cur.some(x => lc(x) === lc(tag))) save(p.id, [...cur, tag]);
    else setErr(t.list.maxTags(MAX_TAGS));
    setDraft("");
  }

  return (
    <>
      <div className="find">
        <input className="search" type="search" placeholder={t.list.search} aria-label={t.list.search} value={q} onChange={e => setQ(e.target.value)} />
        {inUse.length > 0 && (
          <div className="chips" role="group" aria-label={t.list.filterTags}>
            <button className="tg" type="button" aria-pressed={activeSel.length === 0} onClick={() => setSel([])}>{t.list.all}</button>
            {inUse.map(([k, label]) => (
              <button key={k} className="tg" type="button" aria-pressed={sel.includes(k)}
                onClick={() => setSel(s => s.includes(k) ? s.filter(x => x !== k) : [...s, k])}>{label}</button>
            ))}
          </div>
        )}
      </div>
      {err && <p className="msg" role="alert">{err}</p>}
      {shown.length === 0 ? (
        <p className="nomatch">{t.list.noMatch}</p>
      ) : (
        <ul className="plays">
          {shown.map(p => {
            const tags = tagsOf(p);
            const isOpen = open === p.id;
            return (
              <li key={p.id}>
                <Link href={`/spel/${p.id}`} className="play-main">
                  <span className="play-top">
                    <span className="play-name">{p.name}</span>
                    {p.date && <span className="play-date">{p.date}</span>}
                  </span>
                  {tags.length > 0 && <span className="tagrow">{tags.map(t => <span key={t} className="tagpill">{t}</span>)}</span>}
                </Link>
                {canEdit && <>
                  <button className={"btn ghost sm" + (isOpen ? " on" : "")} type="button" aria-expanded={isOpen}
                    onClick={() => { setOpen(isOpen ? null : p.id); setDraft(""); setErr(""); }}>{t.list.tags}</button>
                  <PlayMenu id={p.id} name={p.name} />
                </>}
                {canEdit && isOpen && (
                  <div className="tagedit">
                    <div className="chips">
                      {SUGGESTED_TAGS.map(tag => (
                        <button key={tag} className="tg sm" type="button" aria-pressed={tags.some(x => lc(x) === lc(tag))} onClick={() => toggle(p, tag)}>{tag}</button>
                      ))}
                      {tags.filter(tag => !SUGGESTED_TAGS.some(s => lc(s) === lc(tag))).map(tag => (
                        <button key={tag} className="tg sm" type="button" aria-label={t.list.removeTag(tag)} onClick={() => toggle(p, tag)}>{tag}<Icon name="close" size={14} /></button>
                      ))}
                    </div>
                    <form className="tagadd" onSubmit={e => { e.preventDefault(); add(p); }}>
                      <input value={draft} maxLength={MAX_TAG_LEN} placeholder={t.list.ownTag} aria-label={t.list.ownTag} onChange={e => setDraft(e.target.value)} />
                      <button className="btn ghost sm" type="submit">{t.list.add}</button>
                    </form>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
