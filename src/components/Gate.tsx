import Link from "next/link";
import LangSwitch from "./LangSwitch";
import LegalFooter from "./LegalFooter";

/* The wordmark: a pink ball on the red centre spot. Goes to the start page. */
export function Wordmark({ name, className }: { name: string; className?: string }) {
  return <Link className={"wm" + (className ? " " + className : "")} href="/"><span className="wm-mark" aria-hidden="true" />{name}</Link>;
}

/* The pages you pass through to get in (login, code, team link, invite, trial request): a
   left-aligned column standing on the rink's centre line, the centre circle large and faint
   behind it, skate scratches on the ice. Never used on the board. */
export default function Gate({ brand, children, foot = true, extraFoot }: {
  brand: string;
  children: React.ReactNode;
  foot?: boolean;
  extraFoot?: React.ReactNode;
}) {
  return (
    <div className="gate ice">
      <div className="gate-rink" aria-hidden="true"><span /></div>
      <header className="gate-top">
        <Wordmark name={brand} />
        <LangSwitch />
      </header>
      <main className="gate-main">{children}</main>
      {foot && <LegalFooter extra={extraFoot} />}
    </div>
  );
}
