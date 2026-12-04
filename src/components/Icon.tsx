/* The app's few icons, drawn in the rink's stroke language (square caps, no fills) instead of
   Unicode glyphs: Barlow Condensed has no arrows or crosses, so the browser fell back to a system
   font that sat 3-5 px low in the buttons. Decorative: the button carries the label.
   An icon is one path, or a list of them; a path in the list written as [d, dash] is dashed
   (passes and lobs). */
type Part = string | readonly [string, string];

const PATHS = {
  left: "M19 12H5M11 6l-6 6 6 6",
  right: "M5 12h14M13 6l6 6-6 6",
  close: "M6 6l12 12M18 6L6 18",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  /* ---------- the board: playback, modes, tools (the redesign's set) ---------- */
  play: "M7 4.5l11.5 7.5L7 19.5z",
  playall: "M3.5 5.5l8 6.5-8 6.5zM12.5 5.5l8 6.5-8 6.5z",
  pause: "M7 5v14M17 5v14",
  link: "M10 14l4-4M9.5 6.5l1.5-1.5a4.2 4.2 0 0 1 6 6l-1.5 1.5M14.5 17.5L13 19a4.2 4.2 0 0 1-6-6l1.5-1.5",
  cube: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5",
  quiz: ["M4 4h16v16H4z", "M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.6v.7M12 17h.01"],
  comment: "M4 4h16v12H10l-6 4z",
  undo: "M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3",
  check: "M5 12.5l4.5 4.5L19 7",
  move: "M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3",
  run: "M4 19c5 0 6-12 15-12M15 3.5L19 7l-4 3.5",
  pass: [["M4 20L17 7", "2.2 3"], "M10 6h8v8"],
  lob: [["M3 19C5 7 15 6 19 15", "2.6 2.6"], "M14 14.5l5 1 1.5-5"],
  dir: "M9.5 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM16 7.5l5 4.5-5 4.5",
  erase: "M4 15.5l9.5-9.5 6 6L12 19.5H8zM9 10.5l6 6M14 19.5h6",
  trash: "M4 6.5h16M9 6.5V3.5h6v3M6 6.5l1 14h10l1-14M10 10.5v6M14 10.5v6",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5h.01",
  eye: "M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  tv: "M3 5h18v12H3zM8 21h8",
  video: "M3 6.5h12.5v11H3zM15.5 10.5l5.5-3v9l-5.5-3",
  pencil: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  expand: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  /* a list at the side: show or hide a panel */
  panel: "M3 4h18v16H3zM15 4v16",
  /* ---------- pages: playbook, settings, gates ---------- */
  more: "M5 12h.01M12 12h.01M19 12h.01",
  team: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20v-1.5A4.5 4.5 0 0 1 7.5 14h3a4.5 4.5 0 0 1 4.5 4.5V20M16 4.3a3.5 3.5 0 0 1 0 6.4M21 20v-1.5a4.5 4.5 0 0 0-3-4.2",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20",
  tag: "M3.5 3.5h8l9 9-8 8-9-9zM8 8h.01",
  copy: "M8.5 8.5h11.5v11.5H8.5zM15.5 8.5V4H4v11.5h4.5",
  door: "M14 4h6v16h-6M3 12h12M10 7l5 5-5 5",
  lock: "M5 11h14v10H5zM8 11V7.5a4 4 0 0 1 8 0V11",
  open: "M4 12h15M13 6l6 6-6 6",
  phone: "M7 2.5h10v19H7zM11 18.5h2",
  save: "M12 4v11M7 10l5 5 5-5M4 20h16", // keep on this device (offline)
} satisfies Record<string, string | readonly Part[]>;

/* dots need a wider pen to read as dots */
const WIDTH: Partial<Record<IconName, number>> = { more: 3.6 };

export type IconName = keyof typeof PATHS;

export default function Icon({ name, size = 20, className }: { name: IconName; size?: number; className?: string }) {
  const p: string | readonly Part[] = PATHS[name];
  const parts = typeof p === "string" ? [p] : p;
  return (
    <svg className={"icon" + (className ? " " + className : "")} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {parts.map((part, i) => {
        const [d, dash] = typeof part === "string" ? [part, undefined] : part;
        return <path key={i} d={d} strokeDasharray={dash} fill="none" stroke="currentColor" strokeWidth={WIDTH[name] ?? 2.5} strokeLinecap="square" strokeLinejoin="miter" />;
      })}
    </svg>
  );
}
