/* The app's icons, drawn in the rink's stroke language (24 grid, square caps, no fills) instead
   of Unicode glyphs: Barlow Condensed has no arrows or crosses, so the browser fell back to a
   system font that sat 3-5 px low in the buttons. Decorative: the button carries the label. */
const PATHS = {
  left: "M19 12H5M11 6l-6 6 6 6",
  right: "M5 12h14M13 6l6 6-6 6",
  close: "M6 6l12 12M18 6L6 18",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  team: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20v-1.5A4.5 4.5 0 0 1 7.5 14h3a4.5 4.5 0 0 1 4.5 4.5V20M16 4.3a3.5 3.5 0 0 1 0 6.4M21 20v-1.5a4.5 4.5 0 0 0-3-4.2",
  comment: "M4 4h16v12H10l-6 4z",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20",
  tag: "M3.5 3.5h8l9 9-8 8-9-9zM8 8h.01",
  copy: "M8.5 8.5h11.5v11.5H8.5zM15.5 8.5V4H4v11.5h4.5",
  trash: "M4 6.5h16M9 6.5V3.5h6v3M6 6.5l1 14h10l1-14M10 10.5v6M14 10.5v6",
  link: "M10 14l4-4M9.5 6.5l1.5-1.5a4.2 4.2 0 0 1 6 6l-1.5 1.5M14.5 17.5L13 19a4.2 4.2 0 0 1-6-6l1.5-1.5",
  door: "M14 4h6v16h-6M3 12h12M10 7l5 5-5 5",
  play: "M7 4.5l11.5 7.5L7 19.5z",
  undo: "M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3",
  check: "M5 12.5l4.5 4.5L19 7",
  lock: "M5 11h14v10H5zM8 11V7.5a4 4 0 0 1 8 0V11",
  open: "M4 12h15M13 6l6 6-6 6",
  cube: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5",
  quiz: "M4 4h16v16H4zM9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.6v.7M12 17h.01",
  phone: "M7 2.5h10v19H7zM11 18.5h2",
} as const;

/* dots need a wider pen to read as dots */
const WIDTH: Partial<Record<IconName, number>> = { more: 3.6 };

export type IconName = keyof typeof PATHS;

export default function Icon({ name, size = 20, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={"icon" + (className ? " " + className : "")} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth={WIDTH[name] ?? 2.5} strokeLinecap="square" strokeLinejoin="miter" />
    </svg>
  );
}
