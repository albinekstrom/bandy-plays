import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as nodeModule from "node:module";
import { sv } from "../src/lib/i18n/sv";
import { en } from "../src/lib/i18n/en";
import { requiredDialogKey } from "../src/lib/modal";

/* Every trainer account has an e-mail address, and news mail only with a ticked box:
   - the home page's dialog: who must give an address (needsEmail) and that the page opens it;
   - the dialog's action (addEmail) and Inställningar (setEmail): the address is required,
     needs the password, becomes pending; consent recorded with its wording, withdrawn;
   - the invite (acceptInvite): the address is required on the server too;
   - the dialog's keyboard: Escape never closes it, Tab stays inside.
   On the file store; next/headers and next/cache are test/support/next-request.mjs. */
const SHIM = new URL("./support/next-request.mjs", import.meta.url).href;
const STUB = new URL("./support/client-stub.mjs", import.meta.url).href;
const AFTER = new URL("./support/next-after.mjs", import.meta.url).href; // the confirmation mail's after()
const NAV = new URL("../node_modules/next/dist/client/components/navigation.react-server.js", import.meta.url).href;
const SWAP: Record<string, string> = {
  "next/headers": SHIM, "next/cache": SHIM, "next/navigation": NAV,
  "next/link": STUB, "@/lib/i18n/client": STUB, "@/lib/club": STUB, "next/server": AFTER,
};
type Resolve = (spec: string, ctx: unknown, next: (spec: string, ctx: unknown) => unknown) => unknown;
const { registerHooks } = nodeModule as unknown as { registerHooks(h: { resolve: Resolve }): void };
registerHooks({
  // (the shim's own require of next/server gets the real one)
  resolve: (spec, ctx, next) => SWAP[spec] && (ctx as { parentURL?: string }).parentURL !== SWAP[spec] ? { url: SWAP[spec], shortCircuit: true } : next(spec, ctx),
});
process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
delete process.env.DATABASE_URL;
delete process.env.APP_PASSWORD;
delete process.env.SUPER_ADMIN;
delete process.env.SUPER_ADMIN_TOTP;
delete process.env.RESEND_API_KEY;

type Jar = Map<string, string>;
let jar: Jar;
let users: typeof import("../src/lib/users");
let session: typeof import("../src/lib/session");
let emails: typeof import("../src/lib/emails");
let mk: typeof import("../src/lib/marketing");
let invites: typeof import("../src/lib/invites");
let konton: typeof import("../src/app/konton/actions");
let login: typeof import("../src/app/login/actions");
let u: import("../src/lib/users").UserStore;
const PASS = "rätt häst batteri";

before(async () => {
  process.chdir(mkdtempSync(join(tmpdir(), "bandy-coach-email-")));
  ({ jar } = (await import(SHIM)) as { jar: Jar });
  users = await import("../src/lib/users");
  session = await import("../src/lib/session");
  emails = await import("../src/lib/emails");
  mk = await import("../src/lib/marketing");
  invites = await import("../src/lib/invites");
  konton = await import("../src/app/konton/actions");
  login = await import("../src/app/login/actions");
  u = await users.usersReady();
  const hash = await users.hashPassword(PASS);
  for (const n of ["anna", "bo", "cia", "dan", "eva"]) await u.add(n, hash, "admin", "first");
  await u.add("erik", hash, "player", "first");
  await u.add("laget", hash, "team", "first");
  await u.add("olof", hash, users.OPERATOR);
});

const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
async function as(name: string, lang?: "en") {
  jar.clear();
  jar.set(session.COOKIE, await session.makeToken(name, (await u.account(name))!.version));
  if (lang) jar.set("lang", lang);
}
const me = (name: string, role: import("../src/lib/users").Role) => ({ name, role, team: "first" });
const asks = (name: string, role: import("../src/lib/users").Role) => emails.needsEmail(me(name, role));
/** The digest of what an action threw (redirect), or "" if it returned. */
async function thrown(fn: () => unknown) {
  try { await fn(); return ""; } catch (e) { return String((e as { digest?: string }).digest ?? e); }
}

/* ---------- who is asked ---------- */

test("the dialog: a trainer without an address is asked; pending or confirmed: never again", async () => {
  assert.equal(await asks("anna", "admin"), true);
  // pending (a link is out): not asked
  await emails.confirmations().create("anna", "anna@example.se");
  assert.equal(await asks("anna", "admin"), false);
  // confirmed: not asked
  assert.equal(await u.setConfirmedEmail("bo", "bo@example.se"), "ok");
  assert.equal(await asks("bo", "admin"), false);
  // an old unconfirmed address (from before confirmation) is never mailed: asked
  const file = join(process.cwd(), ".data", "users.json");
  const all = JSON.parse(readFileSync(file, "utf8")) as { name: string; email?: string }[];
  all.find(x => x.name === "cia")!.email = "cia@example.se";
  writeFileSync(file, JSON.stringify(all));
  assert.deepEqual(await u.email("cia"), { email: "cia@example.se", confirmed: false });
  assert.equal(await asks("cia", "admin"), true);
  // a link that expired unused: asked again
  await emails.confirmations().create("dan", "dan@example.se");
  const cf = join(process.cwd(), ".data", "email_confirmations.json");
  const recs = JSON.parse(readFileSync(cf, "utf8")) as { name: string; expiresAt: string }[];
  for (const r of recs) if (r.name === "dan") r.expiresAt = new Date(Date.now() - 1000).toISOString();
  writeFileSync(cf, JSON.stringify(recs));
  assert.equal(await asks("dan", "admin"), true);
});

test("the dialog: never the team account, the operator, an old player account or nobody", async () => {
  assert.equal(await asks("laget", "team"), false);
  assert.equal(await asks("olof", users.OPERATOR), false);
  assert.equal(await asks("erik", "player"), false);
  assert.equal(await emails.needsEmail(null), false);
  // the row decides: a session that says admin for the team account or operator is still never asked
  assert.equal(await asks("laget", "admin"), false);
  assert.equal(await asks("olof", "admin"), false);
  assert.equal(await asks("nobody", "admin"), false);
});

test("the home page opens the dialog for a trainer who must give an address, and only then", async () => {
  const Home = (await import("../src/app/page")).default;
  const EmailPrompt = (await import("../src/components/EmailPrompt")).default;
  /** The EmailPrompt element in the page, if any. */
  const find = (n: unknown): { props: { open: boolean; email: string | null } } | null => {
    if (Array.isArray(n)) { for (const c of n) { const f = find(c); if (f) return f; } return null; }
    if (!n || typeof n !== "object" || !("props" in n)) return null;
    const el = n as { type: unknown; props: { children?: unknown; open: boolean; email: string | null } };
    return el.type === EmailPrompt ? el : find(el.props.children);
  };
  await as("dan"); // his link expired: asked
  assert.deepEqual(find(await Home())?.props, { open: true, email: null });
  await as("cia"); // his old unconfirmed address is offered
  assert.deepEqual(find(await Home())?.props, { open: true, email: "cia@example.se" });
  await as("bo"); // confirmed: there but closed (it shows the notice after saving)
  assert.deepEqual(find(await Home())?.props, { open: false, email: null });
  await as("laget");
  assert.equal(find(await Home()), null);
  jar.clear();
});

/* ---------- the dialog's action and Inställningar ---------- */

test("addEmail: the address is required and needs the password; then pending, and the dialog is done", async () => {
  await as("eva");
  assert.deepEqual(await konton.addEmail(null, form({ email: "", pass: PASS })), { ok: false, msg: sv.errors.emailRequired });
  assert.deepEqual(await konton.addEmail(null, form({ email: "inte en adress", pass: PASS })), { ok: false, msg: sv.errors.emailInvalid });
  // a wrong password: nothing saved, not even a ticked consent
  assert.deepEqual(await konton.addEmail(null, form({ email: "eva@example.se", pass: "fel", marketing: "on" })), { ok: false, msg: sv.errors.wrongCurrentPassword });
  assert.equal(await emails.confirmations().pending("eva"), null);
  assert.equal(await mk.marketing().consent("eva"), null);
  assert.equal(await asks("eva", "admin"), true);
  // right: pending, the notice is the confirmation-mail one, no consent without the box
  assert.deepEqual(await konton.addEmail(null, form({ email: " Eva@Example.se ", pass: PASS })), { ok: true, msg: sv.accounts.emailSent("eva@example.se") });
  assert.equal(await emails.confirmations().pending("eva"), "eva@example.se");
  assert.equal(await mk.marketing().consent("eva"), null);
  assert.equal(await asks("eva", "admin"), false);
});

test("addEmail with the box ticked records the consent with the wording he was shown", async () => {
  await as("cia", "en");
  const r = await konton.addEmail(null, form({ email: "cia@example.se", pass: PASS, marketing: "on" }));
  assert.equal(r?.ok, true);
  const c = (await mk.marketing().consent("cia"))!;
  assert.equal(c.text, en.marketing.optIn);
  assert.ok(Math.abs(Date.parse(c.at) - Date.now()) < 60_000);
  jar.clear();
});

test("Inställningar: the address can be changed but not removed", async () => {
  await as("bo");
  assert.deepEqual(await konton.setEmail(null, form({ email: "", pass: PASS })), { ok: false, msg: sv.errors.emailRequired });
  assert.deepEqual(await u.email("bo"), { email: "bo@example.se", confirmed: true });
  // a team account has none
  await as("laget");
  assert.deepEqual(await konton.setEmail(null, form({ email: "x@example.se", pass: PASS })), { ok: false, msg: sv.errors.teamNoEmail });
  jar.clear();
});

test("Inställningar: consent set when ticked (first yes kept), cleared when unticked; never the team account", async () => {
  await as("bo");
  assert.deepEqual(await konton.setMarketing(null, form({ marketing: "on" })), { ok: true, msg: sv.marketing.on });
  const first = (await mk.marketing().consent("bo"))!;
  assert.equal(first.text, sv.marketing.optIn);
  // ticked again (in English): the first yes and its wording stay
  await as("bo", "en");
  assert.deepEqual(await konton.setMarketing(null, form({ marketing: "on" })), { ok: true, msg: en.marketing.on });
  assert.deepEqual(await mk.marketing().consent("bo"), first);
  const count = await mk.marketing().count();
  // unticked: withdrawn, nothing left of it
  await as("bo");
  assert.deepEqual(await konton.setMarketing(null, form({})), { ok: true, msg: sv.marketing.off });
  assert.equal(await mk.marketing().consent("bo"), null);
  assert.equal(await mk.marketing().count(), count - 1);
  const rec = (JSON.parse(readFileSync(join(process.cwd(), ".data", "users.json"), "utf8")) as Record<string, unknown>[]).find(x => x.name === "bo")!;
  assert.ok(!("marketingAt" in rec) && !("marketingText" in rec));
  // the team account and the operator: refused
  await as("laget");
  assert.deepEqual(await konton.setMarketing(null, form({ marketing: "on" })), { ok: false, msg: sv.errors.notLoggedIn });
  assert.equal(await mk.marketing().set("laget", "x"), false);
  assert.equal(await mk.marketing().set("olof", "x"), false);
  assert.equal(await mk.marketing().set("nobody", "x"), false);
  jar.clear();
});

/* ---------- the invite ---------- */

test("an invite needs an address on the server too; the account gets it pending, consent only when ticked", async () => {
  jar.clear();
  const base = { name: "Fia Ek", pass: "rinkside-42-lang", pass2: "rinkside-42-lang" };
  const inv = await invites.invites().create("anna", "first");
  // no address, or not one: refused before the invite is used or an account made
  assert.equal(await login.acceptInvite(null, form({ ...base, token: inv.token })), sv.errors.emailRequired);
  assert.equal(await login.acceptInvite(null, form({ ...base, token: inv.token, email: "   " })), sv.errors.emailRequired);
  assert.equal(await login.acceptInvite(null, form({ ...base, token: inv.token, email: "fia" })), sv.errors.emailInvalid);
  assert.equal(await invites.invites().valid(inv.token), "first");
  const before = (await u.list()).length;
  // with an address and the box ticked: made, signed in, pending, consent recorded
  assert.match(await thrown(() => login.acceptInvite(null, form({ ...base, token: inv.token, email: "fia@example.se", marketing: "on" }))), /NEXT_REDIRECT;[^;]*;\/;/);
  assert.equal((await u.list()).length, before + 1);
  const fia = (await session.checkToken(jar.get(session.COOKIE)))!.name;
  assert.equal(await emails.confirmations().pending(fia), "fia@example.se");
  assert.equal((await mk.marketing().consent(fia))?.text, sv.marketing.optIn);
  assert.equal(await asks(fia, "admin"), false);
  // without the box: no consent
  jar.clear();
  const inv2 = await invites.invites().create("anna", "first");
  assert.match(await thrown(() => login.acceptInvite(null, form({ name: "Gun Ek", pass: "rinkside-42-lang", pass2: "rinkside-42-lang", token: inv2.token, email: "gun@example.se" }))), /NEXT_REDIRECT/);
  const gun = (await session.checkToken(jar.get(session.COOKIE)))!.name;
  assert.equal(await emails.confirmations().pending(gun), "gun@example.se");
  assert.equal(await mk.marketing().consent(gun), null);
  jar.clear();
});

/* ---------- the dialog's keyboard ---------- */

test("the dialog's keys: Escape never closes it; Tab wraps round its controls", () => {
  for (const at of [-1, 0, 2, 4]) assert.deepEqual(requiredDialogKey("Escape", false, 5, at), { prevent: true });
  assert.deepEqual(requiredDialogKey("Escape", true, 0, -1), { prevent: true });
  assert.deepEqual(requiredDialogKey("Tab", false, 5, 4), { prevent: true, focus: 0 });
  assert.deepEqual(requiredDialogKey("Tab", true, 5, 0), { prevent: true, focus: 4 });
  assert.deepEqual(requiredDialogKey("Tab", false, 5, -1), { prevent: true, focus: 0 }); // focus outside: back in
  assert.deepEqual(requiredDialogKey("Tab", true, 5, -1), { prevent: true, focus: 4 });
  assert.deepEqual(requiredDialogKey("Tab", false, 5, 1), { prevent: false });
  assert.deepEqual(requiredDialogKey("Tab", true, 5, 3), { prevent: false });
  assert.deepEqual(requiredDialogKey("Enter", false, 5, 1), { prevent: false });
});
