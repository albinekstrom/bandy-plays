import Link from "next/link";

/* Dictionary text with a little inline markup: **bold** and [label](/path). Plain strings
   otherwise, so translators never touch JSX. */
export default function Rich({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g);
  return <>{parts.map((p, i) => {
    const b = /^\*\*(.+)\*\*$/.exec(p);
    if (b) return <b key={i}>{b[1]}</b>;
    const a = /^\[(.+)\]\((.+)\)$/.exec(p);
    if (a) return <Link key={i} href={a[2]}>{a[1]}</Link>;
    return p;
  })}</>;
}
