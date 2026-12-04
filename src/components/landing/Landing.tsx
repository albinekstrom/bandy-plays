import Link from "next/link";
import { getT } from "@/lib/i18n/server";
import Rich from "../Rich";
import Icon from "../Icon";
import LangSwitch from "../LangSwitch";
import LegalFooter from "../LegalFooter";
import { Wordmark } from "../Gate";
import { GET_URL } from "../Demo";
import { unlimitedPrice } from "@/lib/access";
import { HeroPreview, HowStep, MiniSteps, PhoneComments, QuizPicture, WallPapers } from "./Visuals";

/* lovtac.se for a visitor (#16): what it does, shown with the app's own drawing of a real
   play; one way in (the demo, no account), getting Lovtac for the team the step after. Free
   for every coach; Premium's prices (landing.pricePremium, /premium). */
export default async function Landing() {
  const t = await getT();
  const L = t.landing;
  return (
    <div className="landing">
      <header className="l-head">
        <div className="l-wrap l-head-row">
          <Wordmark name={t.app.name} />
          <nav aria-label={L.navAria} className="l-nav">
            <span className="l-links">
              <a href="#sa">{L.navHow}</a>
              <a href="#pris">{L.navPrice}</a>
              <Link href="/login">{L.login}</Link>
            </span>
            <LangSwitch />
            <Link className="btn ghost" href="/demo">{L.demo}</Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="l-hero ice" aria-labelledby="l-hero">
          <div className="l-wrap l-hero-row">
            <div className="l-hero-text">
              <h1 id="l-hero" className="l-h1">{L.heroTitle}</h1>
              <p className="l-lead">{L.heroLead}</p>
              <div className="l-cta">
                <Link className="btn big" href="/demo"><Icon name="play" />{L.heroCta}</Link>
                <span className="l-note">{L.heroNote}</span>
              </div>
              <Link className="gate-go" href={GET_URL}>{L.trialLink}<Icon name="right" size={18} /></Link>
            </div>
            <div className="l-hero-vis"><HeroPreview /></div>
          </div>
        </section>

        <section className="l-sec l-white" aria-labelledby="l-new">
          <div className="l-wrap l-stack">
            <div className="l-intro">
              <h2 id="l-new" className="l-h2">{L.newTitle}</h2>
              <p className="l-lead">{L.newLead}</p>
            </div>
            <div className="l-compare">
              <figure>
                <WallPapers />
                <figcaption className="l-body"><Rich text={L.boardCaption} /></figcaption>
              </figure>
              <figure>
                <MiniSteps />
                <figcaption className="l-body"><Rich text={L.stepsCaption} /></figcaption>
              </figure>
            </div>
          </div>
        </section>

        <section id="sa" className="l-sec" aria-labelledby="l-how">
          <div className="l-wrap l-stack">
            <h2 id="l-how" className="l-h2">{L.howTitle}</h2>
            <ol className="l-how">
              {L.how.map((h, i) => (
                <li key={h.h}>
                  <span className="l-num" aria-hidden="true">{i + 1}</span>
                  <h3 className="l-h3">{h.h}</h3>
                  <p className="l-body">{h.p}</p>
                  <div className="l-how-vis"><HowStep n={(i + 1) as 1 | 2 | 3} /></div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="l-sec l-white" aria-labelledby="l-mobile">
          <div className="l-wrap l-row">
            <div className="l-text">
              <h2 id="l-mobile" className="l-h2">{L.mobileTitle}</h2>
              <p className="l-body">{L.mobileText}</p>
              <p className="l-body l-muted">{L.mobileNote}</p>
            </div>
            <div className="l-vis"><PhoneComments /></div>
          </div>
        </section>

        <section className="l-sec" aria-labelledby="l-quiz">
          <div className="l-wrap l-row l-rev">
            <div className="l-text">
              <h2 id="l-quiz" className="l-h2">{L.quizTitle}</h2>
              <p className="l-body">{L.quizText}</p>
            </div>
            <div className="l-vis"><QuizPicture /></div>
          </div>
        </section>

        <section className="l-sec l-navy" aria-labelledby="l-3d">
          <div className="l-wrap l-stack">
            <div className="l-3d-head">
              <h2 id="l-3d" className="l-h2">{L.threeTitle}</h2>
              <p className="l-body">{L.threeText}</p>
            </div>
            <figure className="l-3d">
              {/* a screenshot of the app's own 3D view (public/media), with the neutral board texts */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/media/3d-hall.webp" alt={L.threeAlt} width={1470} height={655} loading="lazy" decoding="async" />
            </figure>
          </div>
        </section>

        <section id="pris" className="l-sec" aria-labelledby="l-price">
          <div className="l-wrap l-price">
            <div className="l-price-box">
              <h2 id="l-price" className="l-h2">{L.priceTitle}</h2>
              <p className="l-price-tag">{L.price}</p>
              <ul className="l-checks">
                {L.priceList.map(x => <li key={x}><Icon name="check" size={22} />{x}</li>)}
              </ul>
              <p className="l-body"><Rich text={L.pricePremium(unlimitedPrice())} /></p>
            </div>
            <div className="l-price-box l-trial">
              <h2 className="l-h2 l-h2-sm">{L.trialTitle}</h2>
              <p className="l-body">{L.trialText}</p>
              <div className="l-cta-row">
                <Link className="btn big" href={GET_URL}>{L.trialCta}</Link>
                <Link className="gate-go" href="/demo">{L.demoFirst}<Icon name="right" size={18} /></Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="l-foot">
        <div className="l-wrap l-foot-row">
          <span className="l-foot-brand"><Wordmark name={t.app.name} className="light" /><span>{L.company}</span></span>
          <LegalFooter />
        </div>
      </footer>
    </div>
  );
}
