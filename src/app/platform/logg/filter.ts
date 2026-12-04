import { LOG_EVENTS, type LogFilter } from "@/lib/platformlog";
import { addDays, isDate, stockholmStart } from "@/lib/access";

export const PAGE_SIZE = 50;
/** The most rows one CSV export holds (newest first). */
export const CSV_MAX = 20_000;

type Params = Record<string, string | string[] | undefined>;
const one = (p: Params, k: string) => { const v = p[k]; return ((Array.isArray(v) ? v[0] : v) ?? "").trim(); };

/** The log page's and the CSV export's filter from the query: what the form shows (dates as
    typed, YYYY-MM-DD in Stockholm, "to" inclusive) and what the store gets (ISO times). */
export function logFilter(p: Params) {
  const ev = one(p, "event");
  const form = {
    event: (LOG_EVENTS as readonly string[]).includes(ev) ? ev : "",
    name: one(p, "name").toLowerCase().slice(0, 40),
    from: isDate(one(p, "from")) ? one(p, "from") : "",
    to: isDate(one(p, "to")) ? one(p, "to") : "",
  };
  const filter: LogFilter = {
    event: form.event || null, name: form.name || null,
    from: form.from ? stockholmStart(form.from) : null,
    to: form.to ? stockholmStart(addDays(form.to, 1)) : null,
  };
  const page = Math.min(10_000, Math.max(1, Math.floor(Number(one(p, "page"))) || 1));
  return { form, filter, page };
}

/** The query string for these form values (and page), without empty ones. */
export function logQuery(form: Record<string, string>, page?: number) {
  const q = new URLSearchParams(Object.entries(form).filter(([, v]) => v));
  if (page && page > 1) q.set("page", String(page));
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** One CSV field: quoted, and text a spreadsheet would run as a formula made inert. */
export function csvField(v: unknown) {
  let s = v == null ? "" : typeof v === "string" ? v : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}
