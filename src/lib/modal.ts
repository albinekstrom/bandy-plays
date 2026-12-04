/* A required dialog's keyboard (components/EmailPrompt.tsx): it has no close, so Escape does
   nothing (and goes no further), and Tab wraps round its own controls. Pure, so it is tested
   without a browser. */

/** What a key does: `prevent` the browser's default (and other listeners), and the index of
    the control to focus, if any. `count` controls, `at` the focused one (-1: none of them). */
export function requiredDialogKey(key: string, shift: boolean, count: number, at: number): { prevent: boolean; focus?: number } {
  if (key === "Escape") return { prevent: true }; // never closes
  if (key !== "Tab" || count === 0) return { prevent: false };
  if (shift && at <= 0) return { prevent: true, focus: count - 1 };
  if (!shift && (at === -1 || at === count - 1)) return { prevent: true, focus: 0 };
  return { prevent: false };
}

/** Make everything on the page but `node` (and its ancestors) inert, so neither a click, the
    keyboard nor a screen reader reaches it. Returns the undo. */
export function inertOutside(node: Element): () => void {
  const made: Element[] = [];
  for (let n: Element = node; n.parentElement && n !== n.ownerDocument.body; n = n.parentElement) {
    for (const s of Array.from(n.parentElement.children)) {
      if (s !== n && !s.hasAttribute("inert")) { s.setAttribute("inert", ""); made.push(s); }
    }
  }
  return () => made.forEach(s => s.removeAttribute("inert"));
}
