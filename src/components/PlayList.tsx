"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import PlayMenu from "./PlayMenu";
import { MAX_TAGS, MAX_TAG_LEN, cleanTags } from "@/lib/tags";
import { useT } from "@/lib/i18n/client";
import Icon from "./Icon";

export interface PlayItem {
  id: string;
  name: string;
  date: string;       // "" = not shown (the team login)
  tags?: string[];
  steps?: number;
  shared?: boolean;   // the team login sees it (shown to trainers only)
  comments?: number;
}
const lc = (s: string) => s.toLocaleLowerCase("sv");

/* One play in a list: the name, then what it holds (steps, shared with the team, comments,
   when it changed) and its tags. The ⋯ menu beside it is the row's only action. */
export function PlayRow({ p, href, tags = p.tags ?? [], menu, children }: {
  p: PlayItem;
  href: string;
  tags?: string[];
  menu?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const t = useT();
  return (
    <li>
      <Link href={href} className="play-main">
        <span className="play-name">{p.name || t.common.unnamedPlay}</span>
        <span className="play-meta">
          {p.steps ? <span>{t.list.steps(p.steps)}</span> : null}
          {p.shared && <span className="play-shared"><Icon name="team" size={18} />{t.list.sharedMark}</span>}
          {p.comments ? <span className="play-comments"><Icon name="comment" size={18} />{p.comments}<span className="sr-only"> {t.list.commentCount(p.comments)}</span></span> : null}
          {p.date && <span>{p.date}</span>}
        </span>
        {tags.length > 0 && <span className="tagrow">{tags.map(x => <span key={x} className="tagpill">{x}</span>)}</span>}
      </Link>
      {menu}
      {children}
    </li>
  );
}

export default function PlayList({ plays, canEdit = false }: { plays: PlayItem[]; canEdit?: boolean }) {
  const t = useT();
  const SUGGESTED_TAGS = t.list.suggestedTags;
  const [over, setOver] = useState<Record<string, string[]>>({});
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string[]>([]); // lower-cased
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");

  const tagsOf = (p: PlayItem) => over[p.id] ?? p.tags ?? [];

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
  const sharedCount = plays.filter(p => p.shared).length;

  async function save(id: string, next: string[]) {
    const prev = over[id];
    const clean = cleanTags(next);
    setOver(o => ({ ...o, [id]: clean }));
    setErr("");
    try {
      const r = await fetch(`/api/plays/${id}/tags`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ tags: clean }) });
      if (!r.ok) throw new Error(r.status === 402 ? "readOnly" : ""); // 402: the team has no valid access
    } catch (e) {
      setOver(o => { const n = { ...o }; if (prev) n[id] = prev; else delete n[id]; return n; });
      setErr((e as Error).message === "readOnly" ? t.access.readOnlyAction : t.list.saveTagsFailed);
    }
  }

  function toggle(p: PlayItem, tag: string) {
    const cur = tagsOf(p);
    const has = cur.some(x => lc(x) === lc(tag));
    if (!has && cur.length >= MAX_TAGS) { setErr(t.list.maxTags(MAX_TAGS)); return; }
    save(p.id, has ? cur.filter(x => lc(x) !== lc(tag)) : [...cur, tag]);
  }
  function add(p: PlayItem) {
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
        <label className="search-wrap">
          <span className="sr-only">{t.list.search}</span>
          <Icon name="search" />
          <input className="search" type="search" placeholder={t.list.search} value={q} onChange={e => setQ(e.target.value)} />
        </label>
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
      <section className="plays-sec" aria-label={t.home.plays}>
        <p className="plays-count">{t.list.count(plays.length, sharedCount)}</p>
        {err && <p className="msg" role="alert">{err}</p>}
        {shown.length === 0 ? (
          <p className="nomatch">{t.list.noMatch}</p>
        ) : (
          <ul className="plays">
            {shown.map(p => {
              const tags = tagsOf(p);
              const isOpen = open === p.id;
              return (
                <PlayRow key={p.id} p={p} href={`/spel/${p.id}`} tags={tags}
                  menu={canEdit && <PlayMenu id={p.id} name={p.name} onTags={() => { setOpen(isOpen ? null : p.id); setDraft(""); setErr(""); }} />}>
                  {canEdit && isOpen && (
                    <div className="tagedit">
                      <div className="tagedit-head">
                        <b>{t.list.tags}</b>
                        <button className="icon-btn" type="button" aria-label={t.common.close} onClick={() => setOpen(null)}><Icon name="close" /></button>
                      </div>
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
                </PlayRow>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
