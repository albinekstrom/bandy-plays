import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { usersReady } from "@/lib/users";
import { plans } from "@/lib/plans";
import { clubs, FIRST_INVOICE_CAP } from "@/lib/clubs";
import { clubAdminOf } from "@/lib/clubadmin";
import { accountList, teamList } from "@/lib/platformdata";
import { aiUsage } from "@/lib/billing";
import { clubRunning, normalStatus, premiumOf, todayIn, unlimitedPrice, withClub, DEFAULT_PLAN, type Tier } from "@/lib/access";
import { stripeConfig } from "@/lib/stripe";
import { shownNames } from "@/lib/clubLogin";
import { getT, locale } from "@/lib/i18n/server";
import { intlTag } from "@/lib/i18n";
import AppHeader from "@/components/AppHeader";
import { ActForm, BuyForm, PortalButton } from "./forms";
import { addAdmin, decideClubRequest, giveLicence, handOver, moveLicence, removeClubAdmin, removeLicence, setQuantities } from "./actions";

/* The club page, for the club's admins only (others go to Inställningar): the club's
   licences and how they are paid, its teams (where Premium comes from, the tier, AI use this
   month) with a licence to give, take back or move, requests to become club admin, and the
   club's admins. The buttons are server actions that check the club admin again. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t.home.club} · ${t.app.name}` };
}

export default async function ClubPage({ searchParams }: PageProps<"/klubb">) {
  const t = await getT();
  const C = t.club;
  const me = await currentUser();
  if (!me) redirect("/login");
  const a = await clubAdminOf(me);
  if (!a) redirect("/konton");
  const u = await usersReady();
  const store = clubs();
  const today = todayIn();
  const [allTeams, stored, billing, licences, admins, pending, people] = await Promise.all([
    teamList(), plans().all(), store.billing(a.club), store.licences(a.club), store.admins(a.club),
    store.requests({ club: a.club, status: "pending" }), accountList(),
  ]);
  const teams = allTeams.filter(x => x.clubId === a.club);
  const teamIds = new Set(teams.map(x => x.id));
  const lic = new Map(licences.map(l => [l.team, l]));
  const usage = new Map(await Promise.all(teams.map(async x => [x.id, await aiUsage(x.id)] as const)));
  const coaches = people.filter(p => p.role === "admin" && p.teams.some(id => teamIds.has(id)));
  const shown = await shownNames(u, [me.name, ...admins.map(x => x.name), ...pending.map(r => r.name), ...coaches.map(c => c.name)]);
  const fmt = new Intl.DateTimeFormat(intlTag(await locale()), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const date = (d: string) => fmt.format(new Date(d + "T00:00:00Z"));
  const day = new Intl.DateTimeFormat(intlTag(await locale()), { day: "numeric", month: "short", timeZone: "Europe/Stockholm" });
  const cfg = stripeConfig();
  const running = clubRunning(billing, today);
  const status = billing ? normalStatus(billing.status) : "basic";
  const live = !!billing?.subscription && (status === "premium" || status === "cancelled" || status === "past_due");
  const tiers: Tier[] = ["premium", "premium_unlimited"];
  const tierName: Record<Tier, string> = { premium: t.premium.name, premium_unlimited: t.premium.unlimitedName };
  const qty = billing?.qty ?? { premium: 0, premium_unlimited: 0 };
  const used = (tier: Tier) => licences.filter(l => l.tier === tier).length;
  const free = running ? tiers.filter(x => used(x) < qty[x]) : [];
  const capped = !billing?.paidAt; // an invoice is capped until the club has paid once
  const thanks = (await searchParams).klart === "1";
  const teamName = (id: string) => teams.find(x => x.id === id)?.name ?? "";
  const state = !billing?.subscription ? C.billing.none
    : status === "premium" ? C.billing.premium
    : status === "cancelled" && running ? C.billing.cancelled(date(billing.ends!))
    : status === "past_due" && running ? C.billing.pastDue(date(billing.ends!))
    : C.billing.ended;

  return (
    <main className="page">
      <AppHeader t={t} team={a.clubName} me={me} shown={shown.get(me.name)!} current="club" club />
      {thanks && <p className="notice" role="status">{C.thanks}</p>}

      <section className="acc-group" aria-labelledby="c-lic">
        <h2 id="c-lic" className="acc-group-h">{C.licences}</h2>
        <p className="acc-note">{C.licencesNote}</p>
        <section className="acc">
          <p>{state} {billing?.collection && live ? C.paidBy[billing.collection] : ""}</p>
          {(qty.premium > 0 || qty.premium_unlimited > 0) && (
            <ul className="acc-rows">
              {tiers.map(x => (
                <li key={x}><span className="acc-name">{tierName[x]}</span><span className="acc-note">{C.count(qty[x], used(x))}</span></li>
              ))}
            </ul>
          )}
        </section>
        {live ? (
          <section className="acc">
            <h3 className="acc-h3">{C.changeQty}</h3>
            <p className="acc-note">{C.changeQtyNote}{billing?.collection === "invoice" && capped ? ` ${C.invoiceCap(FIRST_INVOICE_CAP)}` : ""}</p>
            <ActForm action={setQuantities} className="acc-form">
              <div className="club-qty">
                <label>{t.premium.name}<input name="premium" type="number" inputMode="numeric" min={0} max={200} defaultValue={qty.premium} className="field" /></label>
                <label>{t.premium.unlimitedName}<input name="unlimited" type="number" inputMode="numeric" min={0} max={200} defaultValue={qty.premium_unlimited} className="field" disabled={!cfg?.priceUnlimited} /></label>
              </div>
              <button className="btn" type="submit" disabled={!cfg}>{C.saveQty}</button>
            </ActForm>
          </section>
        ) : (
          <section className="acc">
            <h3 className="acc-h3">{C.buyTitle}</h3>
            <p className="acc-note">{t.premium.price}, {t.premium.unlimitedName} {t.premium.unlimitedPrice(unlimitedPrice())}. {t.premium.inclVat}</p>
            {cfg ? <BuyForm unlimited={!!cfg.priceUnlimited} clubName={a.clubName} cap={capped ? FIRST_INVOICE_CAP : null} /> : <p className="acc-note">{t.premium.notSetUp}</p>}
          </section>
        )}
        {billing?.customer && (
          <section className="acc">
            <h3 className="acc-h3">{C.portal}</h3>
            <p className="acc-note">{C.portalNote}</p>
            <PortalButton />
          </section>
        )}
      </section>

      <section className="acc-group" aria-labelledby="c-teams">
        <h2 id="c-teams" className="acc-group-h">{C.teams}</h2>
        <ul className="club-teams">
          {teams.map(x => {
            const l = lic.get(x.id) ?? null;
            const own = premiumOf(stored.get(x.id) ?? DEFAULT_PLAN, today);
            const p = withClub(own, l ? { club: l.club, tier: l.tier, replaced: l.replaced, billing } : null, today);
            const source = p.source === "club" ? C.sources.club
              : !p.premium ? C.sources.free
              : p.status === "gift" ? C.sources.gift : p.status === "trial" ? C.sources.trial : C.sources.own;
            const others = running ? teams.filter(o => o.id !== x.id && !lic.has(o.id)) : [];
            // the operator's gift wins over a licence (withClub): say so; for good, none to give
            const gift = own.premium && own.status === "gift" ? (own.ends ? C.giftUntil(date(own.ends)) : C.giftForGood) : null;
            return (
              <li key={x.id} className="club-team">
                <div className="club-team-head">
                  <span className="acc-name">{x.name}</span>
                  <span className={"club-chip" + (p.premium ? " on" : "")}>{source}{p.tier ? ` · ${tierName[p.tier]}` : ""}</span>
                </div>
                <p className="acc-note">{C.ai(usage.get(x.id) ?? 0)}{l ? ` · ${C.licences}: ${tierName[l.tier]}` : ""}</p>
                {gift && <p className="acc-note">{gift}</p>}
                <div className="club-team-acts">
                  {l ? <>
                    <ActForm action={removeLicence} className="club-act">
                      <input type="hidden" name="team" value={x.id} />
                      <button className="btn ghost sm" type="submit">{C.remove}</button>
                    </ActForm>
                    {others.length > 0 && (
                      <ActForm action={moveLicence} className="club-act">
                        <input type="hidden" name="team" value={x.id} />
                        <label className="club-inline">{C.moveTo}
                          <select name="to" className="field">{others.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
                        </label>
                        <button className="btn ghost sm" type="submit">{C.move}</button>
                      </ActForm>
                    )}
                  </> : free.length > 0 ? (
                    <ActForm action={giveLicence} className="club-act">
                      <input type="hidden" name="team" value={x.id} />
                      <select name="tier" className="field" aria-label={t.platform.tier}>{free.map(f => <option key={f} value={f}>{tierName[f]}</option>)}</select>
                      <button className="btn sm" type="submit" disabled={own.premium && own.status === "gift" && !own.ends}>{C.give}</button>
                    </ActForm>
                  ) : <span className="acc-note">{running ? C.noFree : C.notRunning}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {pending.length > 0 && (
        <section className="acc-group" aria-labelledby="c-req">
          <h2 id="c-req" className="acc-group-h">{C.requests(pending.length)}</h2>
          <ul className="acc-rows">
            {pending.map(r => {
              const team = coaches.find(c => c.name === r.name)?.teams.find(id => teamIds.has(id));
              return (
                <li key={r.id}>
                  <div>
                    <span className="acc-name">{shown.get(r.name) ?? r.name}</span>
                    <p className="acc-note">{C.requestFrom(r.email, team ? teamName(team) : "", day.format(new Date(r.createdAt)))}</p>
                    {r.role && <p className="acc-note">{C.requestRole(C.roles[r.role], r.phone ?? "")}</p>}
                    {r.note && <p className="acc-note club-quote">{r.note}</p>}
                  </div>
                  <div className="code-row">
                    <ActForm action={decideClubRequest}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="do" value="approve" /><button className="btn sm" type="submit">{C.approve}</button></ActForm>
                    <ActForm action={decideClubRequest}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="do" value="deny" /><button className="btn ghost sm" type="submit">{C.deny}</button></ActForm>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="acc-group" aria-labelledby="c-admins">
        <h2 id="c-admins" className="acc-group-h">{C.admins}</h2>
        <p className="acc-note">{C.adminsNote}</p>
        <ul className="acc-rows">
          {admins.map(x => (
            <li key={x.name}>
              <span className="acc-name">{shown.get(x.name)}{x.name === me.name ? ` ${t.accounts.you}` : ""}</span>
              {admins.length > 1 && (
                <ActForm action={removeClubAdmin}><input type="hidden" name="name" value={x.name} /><button className="btn ghost sm" type="submit">{C.removeAdmin}</button></ActForm>
              )}
            </li>
          ))}
        </ul>
        {coaches.some(c => !admins.some(x => x.name === c.name)) && (
          <ActForm action={addAdmin} className="acc-form">
            <label>{C.addAdmin}
              <select name="name" className="field">
                {coaches.filter(c => !admins.some(x => x.name === c.name)).map(c => <option key={c.name} value={c.name}>{shown.get(c.name)}</option>)}
              </select>
            </label>
            <button className="btn ghost" type="submit">{C.addAdminButton}</button>
          </ActForm>
        )}
        {coaches.some(c => !admins.some(x => x.name === c.name)) && (
          <ActForm action={handOver} className="acc-form">
            <label>{C.handOver}
              <select name="to" className="field">
                {coaches.filter(c => !admins.some(x => x.name === c.name)).map(c => <option key={c.name} value={c.name}>{shown.get(c.name)}</option>)}
              </select>
            </label>
            <button className="btn ghost" type="submit">{C.handOverButton}</button>
          </ActForm>
        )}
      </section>
    </main>
  );
}
