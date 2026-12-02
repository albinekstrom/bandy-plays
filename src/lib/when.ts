/* A short, relative date for lists: "i dag 19:05", "i går 08:30", "3 dec. 19:05" this year,
   "3 dec. 2025" before that. Days are counted in the given time zone (the server passes
   Europe/Stockholm; the browser its own). */
export function shortWhen(
  iso: string,
  tag: string,
  words: { today: string; yesterday: string },
  now: Date = new Date(),
  timeZone?: string,
): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const day = (x: Date) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
  const time = new Intl.DateTimeFormat(tag, { timeZone, hour: "2-digit", minute: "2-digit" }).format(d);
  const today = day(now), that = day(d);
  if (that === today) return `${words.today} ${time}`;
  if (that === day(new Date(now.getTime() - 864e5))) return `${words.yesterday} ${time}`;
  if (that.slice(0, 4) === today.slice(0, 4)) {
    return `${new Intl.DateTimeFormat(tag, { timeZone, day: "numeric", month: "short" }).format(d)} ${time}`;
  }
  return new Intl.DateTimeFormat(tag, { timeZone, day: "numeric", month: "short", year: "numeric" }).format(d);
}
