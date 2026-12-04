"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { foldClub, prepareClubs, searchClubs, sortClubs } from "@/lib/clubSearch";
import Icon from "./Icon";

type Item = { name: string; spans: [number, number][] };

/* The Klubb field: a text field with the clubs in a list right below it (the ARIA combobox
   pattern). Opened by a click, the arrow keys or the button: every club, A-Ö, the current one
   marked; typing filters and ranks them (lib/clubSearch.ts) with the best one ready for Enter.
   The field itself stays a plain uncontrolled input named `club`, so the form posts the typed
   text and works the same before hydration; picking a club only fills it in. */
export default function ClubPicker({ clubs, club, autoFocus }: { clubs: string[]; club: string; autoFocus?: boolean }) {
  const t = useT();
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const prepared = useMemo(() => prepareClubs(clubs), [clubs]);
  const all = useMemo<Item[]>(() => sortClubs(clubs).map(name => ({ name, spans: [] })), [clubs]);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState(""); // "" = every club
  const [active, setActive] = useState(-1);

  const items: Item[] = filter.trim() ? searchClubs(prepared, filter) : all;
  const current = open && active >= 0 && active < items.length ? active : -1;
  const optId = (i: number) => `${listId}-${i}`;

  // keep the active option in view (arrow keys, or the current club when the list opens);
  // only the list scrolls, never the page
  useEffect(() => {
    const ul = list.current, li = ul?.children[current] as HTMLElement | undefined;
    if (!ul || !li) return;
    if (li.offsetTop < ul.scrollTop) ul.scrollTop = li.offsetTop;
    else if (li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = li.offsetTop + li.offsetHeight - ul.clientHeight;
  }, [current, open, filter]);

  /** Opens for what is in the field: every club when it's empty or already a club, else the matches. */
  function show(value: string, everything = false) {
    const key = foldClub(value);
    const at = key ? all.findIndex(c => foldClub(c.name) === key) : -1;
    if (everything || !key || at >= 0) { setFilter(""); setActive(at); }
    else { setFilter(value); setActive(0); }
    setOpen(true);
  }

  function choose(i: number) {
    const el = input.current;
    if (el && items[i]) el.value = items[i].name;
    setOpen(false);
    setFilter("");
    setActive(-1);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const el = e.currentTarget;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open || e.altKey) show(el.value);
        else setActive(Math.min(current + 1, items.length - 1));
        break;
      case "ArrowUp":
        if (!open) break;
        e.preventDefault();
        if (e.altKey) setOpen(false);
        else setActive(Math.max(current - 1, -1));
        break;
      case "Enter":
        if (current >= 0) { e.preventDefault(); choose(current); }
        else setOpen(false);
        break;
      case "Escape":
        if (open) { e.preventDefault(); setOpen(false); }
        else if (el.value) { el.value = ""; setFilter(""); }
        break;
      case "Tab":
        if (current >= 0 && filter.trim()) choose(current); // what was typed becomes the club it found
        else setOpen(false);
        break;
    }
  }

  const expanded = open && (items.length > 0 || !!filter.trim());
  return (
    <div className="club-pick">
      <input ref={input} id="club" name="club" className="field" defaultValue={club} placeholder={t.auth.clubSearch}
        role="combobox" aria-autocomplete="list" aria-expanded={expanded} aria-controls={listId}
        aria-activedescendant={current >= 0 ? optId(current) : undefined}
        autoComplete="off" autoCorrect="off" autoCapitalize="words" spellCheck={false} maxLength={120} autoFocus={autoFocus} required
        onInput={e => { const v = e.currentTarget.value; setFilter(v); setActive(v.trim() ? 0 : -1); setOpen(true); }}
        onClick={e => { if (!open) show(e.currentTarget.value); }}
        onKeyDown={onKeyDown} onBlur={() => setOpen(false)} />
      <button type="button" className="club-pick-btn" tabIndex={-1} aria-label={t.auth.clubShowAll} aria-controls={listId} aria-expanded={expanded}
        onMouseDown={e => e.preventDefault()}
        onClick={() => { if (open) setOpen(false); else { input.current?.focus(); show(input.current?.value ?? "", true); } }}>
        <Icon name="down" size={18} />
      </button>
      <ul ref={list} id={listId} role="listbox" aria-label={t.auth.club} className="club-pick-list" hidden={!open || !items.length}
        onMouseDown={e => e.preventDefault() /* keep the focus in the field */}>
        {open && items.map((c, i) => (
          <li key={c.name} id={optId(i)} role="option" aria-selected={i === current} onClick={() => choose(i)}>
            <Marked name={c.name} spans={c.spans} />
          </li>
        ))}
      </ul>
      {open && !items.length && filter.trim() && <p className="club-pick-none" role="status">{t.auth.clubNone}</p>}
    </div>
  );
}

/** The name with the matched parts in <mark>, in one span (the option is a flex box, which
    would drop the spaces between separate text pieces). */
function Marked({ name, spans }: Item) {
  if (!spans.length) return <span>{name}</span>;
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const [s, e] of spans) {
    if (s > at) out.push(name.slice(at, s));
    out.push(<mark key={s}>{name.slice(s, e)}</mark>);
    at = e;
  }
  if (at < name.length) out.push(name.slice(at));
  return <span>{out}</span>;
}
