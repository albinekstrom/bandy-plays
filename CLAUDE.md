# Lovtac

A tactics board for a bandy coach: draw plays step by step on a rink, play them back, view them in 3D. Live at https://lovtac.se (repo albinekstrom/lovtac). **UI text is Swedish and English** (`src/lib/i18n/`); code and comments are English.

Read `AGENTS.md` first: this is Next.js 16 (App Router, `proxy.ts` instead of middleware, async `params`). Docs ship in `node_modules/next/dist/docs/`.

## Languages (i18n)
- All UI text lives in `src/lib/i18n/sv.ts` (source of truth) and `en.ts` (typed as the same shape, so a missing key fails `npm run check`). **New UI text goes into both dictionaries**; never hard-code user-visible strings in components, server actions, route handlers or `src/lib`. Functions are fine for plurals and interpolation; `**bold**` and `[label](/path)` work in strings shown through `<Rich>`. `test/i18n.test.ts` checks the key sets match and nothing is empty.
- Locale: `lang` cookie (`sv`|`en`), else Swedish (the browser's language is ignored); no URL prefix. Server: `await getT()` / `await locale()` from `src/lib/i18n/server.ts`. Client: `useT()` / `useLocale()` from `src/lib/i18n/client.tsx` (the root layout passes the locale; the dictionary is looked up on the client because it holds functions). The switcher is `components/LangSwitch.tsx` (server action `setLocale`).
- Sport definitions hold no text: position names, short codes and the zone label are `sports.<id>` in the dictionaries (`positionName`, `positionCode`, `sportText` in `src/lib/sports`). The code stored on a piece (e.g. `VB`) is data and stays; only its display changes.
- Stored data is never translated (play names, step texts, tags, variant names). Names given at creation (new play, copy, unnamed) use the creator's language.

## Commands
- `npm run dev` — local server (http://localhost:3000)
- `npm run check` — typecheck + lint; run before every commit
- `npm run build` — production build
- After adding a route: `npx next typegen` (route types for `RouteContext` / `PageProps`)

## Stack and data
- Next.js 16 + React 19, plain CSS in `src/app/globals.css` (tokens on `:root`, Barlow Condensed + Inter), three.js for 3D.
- Storage picks itself (`src/lib/store.ts`, `users.ts`, `remote.ts`): **Neon Postgres when `DATABASE_URL` is set, else local files in `.data/`** (git-ignored). Tables are created on first use (`init()` with `CREATE/ALTER ... IF NOT EXISTS`); there are no migration files.
- A play = `pieces` + `steps` (+ `variants`) stored as jsonb `data`; tags and share token are separate columns so the editor's autosave (PUT of `data`) never wipes them.
- Units are metres: x 0–105 along the rink (we attack towards +x), y 0–65 across; directions in degrees, 0 = +x.

## Auth
- Accounts: name (stored lowercase, shown in capitals) + scrypt password. Session cookie `<name>.<exp>.<version>.<hmac>` signed with `AUTH_SECRET` (`src/lib/session.ts`); `currentUser()` refuses it when `users.session_version` has moved on (password change, role change, "Logga ut överallt"); old 3-part cookies count as version 0. Failed logins, team links and password checks are rate-limited in `src/lib/ratelimit.ts`; new passwords go through `passwordProblem` (`src/lib/password.ts`).
- One team for now (several teams: #11). Users are the team's trainers, all **admin**; new ones only through a one-time invite (`src/lib/invites.ts`, table `invites`, token stored hashed, 7 days, `/inbjudan/<token>`). Players have no accounts: they use the **team** login (the shared account `laget`: reached only through the team link, no password, sees only the plays shared with the team, signs comments with a typed name). Old **player** accounts are only listed for removal on Inställningar (/konton). Enforce in the API/server actions with `isAdmin()` / `currentUser()` / `canSee()` / `visible()` from `src/lib/auth.ts`, not only in the UI.
- Team login: "Dela" on the home page (`components/ShareTeam.tsx`) saves which plays the team sees (`settings.team_plays`, ids; shared live, so edits show at once) and opens the login if needed (account `laget` + secret in `settings.team_link`). The link stays when the choice changes; "Ny länk" replaces the secret and bumps the account's session version; "Stäng av" removes the account. `/lag/<token>` logs in with a button (POST).
- Comments: table `comments` (`src/lib/comments.ts`, API `/api/plays/[id]/comments`), per play, optionally tied to a step + line. Admins remove any, personal accounts their own, the team account none.
- First start: `APP_PASSWORD` seeds the account `daniel` (admin). The team's name is `settings.team_name` (set on Inställningar, /konton; falls back to `app.club`). The old `team_code` row is no longer read.
- Platform (`/platform`, `src/lib/platform.ts`; replaces the old `/admin`, which now answers 404): the service owner's page (trial requests, audit log). Only the **operator**: a `users` row with role `operator`, made once by `npm run operator:new -- <name>` (password from the TTY; against production only after this version is deployed: older versions don't know the role), named in env `SUPER_ADMIN`, TOTP secret in env `SUPER_ADMIN_TOTP` (`npm run totp:new -- <name>`); unset or invalid in production = nobody gets in; unset in local dev = no code asked (warned). The coaches' app refuses the role everywhere (`currentUser`/`canSee`/`visible`/`coachLogin`, never listed, never an admin, name reserved for invites); `DEV_NO_LOGIN` gives no platform access.
  - Sign-in: name + password + code every time; every failure gives the same message after ≥1.5 s, scrypt runs for any name, rate-limited per IP and per name from that IP (no cross-IP per-name ceiling, so nobody can lock the operator out from elsewhere), each TOTP step once. Own cookie `lovtac_platform` (`p1.<name>.<exp>.<version>.<hmac>`, key HKDF'd from `AUTH_SECRET`), `Path=/platform`, HttpOnly, SameSite=Strict, absolute 8 h, never renewed (the proxy leaves `/platform` alone); sign-out bumps the operator's `session_version`. Every other path under `/platform` is a 404; its page and server actions check `currentOperator()` themselves. Headers: noindex + no-store (`next.config.ts`).
  - Audit log: append-only table `platform_log` (`src/lib/platformlog.ts`): every checked sign-in attempt (ok/fail + reason; attempts the rate limiter refused are not logged; a typed name other than the operator's is stored as "other"), sign-out and action, IP only as the rate limiter's keyed hash; the last 50 show on the page. A failing log write never undoes a sign-in or action.
  - A coaches' account that `SUPER_ADMIN` still names (role ≠ operator) keeps the old protection: `/login` asks for the `SUPER_ADMIN_TOTP` code at `/login/kod` (`coachEnvKey`).
- Own two-factor (optional, trainers only; Inställningar, `src/lib/mfa.ts`): columns `users.totp_secret` (AES-256-GCM, key HKDF'd from `AUTH_SECRET`, `v1.` prefix, name as AAD), `totp_enabled_at`, `totp_step`, `totp_backup` (8 HMAC'd one-time codes, shown once). On: password + a code; off: password + a code or backup code; both bump `session_version` and re-issue this session. A password login for such an account only sets a 5-min signed pending cookie (`bp_2fa_pending`, name + session_version, `src/lib/twofactor.ts`): the session comes from `/login/kod` (TOTP or backup code, ±1 step, each step once, rate-limited). Changing `AUTH_SECRET` makes stored secrets unreadable.
- Public without login: `/login`, `/dela/<token>` (read-only shared play), `/lag/<token>` (team link), `/inbjudan/<token>` (trainer invite), `/platform` (its own sign-in, see above). See the matcher and `proxy()` in `src/proxy.ts`. Token pages use `referrer: "same-origin"`, not `no-referrer`: with that a form POST before hydration gets `Origin: null` and Next refuses the server action.

## Map
- `src/components/Editor.tsx` — the board: play/edit modes, branches, quiz, passing lanes, space map, tasks, share, presentation + phone remote. Big file; the pure logic lives in `src/lib/`.
- `src/lib/play.ts` (motion: `plan`/`frameAt`), `geom.ts`, `lines.ts` (variants), `lanes.ts`, `space.ts`, `auto.ts`, `tasks.ts`, `video.ts` (canvas + MediaRecorder export).
- `src/lib/sports/` — sport as configuration (`Sport`: size, players, positions, start shapes, markings, 3D surface, optional features like bandy's växlingszon). A play's optional `sport` id picks one (`sportOf`); missing = bandy. Read sizes and names from the play's sport, never hard-code 105 × 65.
- `src/components/LineupEditor.tsx` — the team lineup (/uppstallning, settings `lineup`): full-screen rink, "Start 11"/"Avbytare" side panel, a substitute's optional `replaces` (id of the player on the ice) drawn as a line.
- `src/components/View3D.tsx` + `three/` — first-person 3D, environments (hall/outdoor/arena), skaters.

## Rules
- Never commit plays copied from the owner's encrypted page (albinekstrom.github.io/bandy): the repo is public. Import them into the database instead.
- Never point local dev at the production database to experiment; use the file store or a Neon branch.
- Test motion/geometry with small `npx tsx` scripts against `src/lib/*`; check UI in a browser at desktop and 390 px phone width.
- Pushing to `main` deploys to Vercel (functions pinned to `fra1`, next to the Neon database).
- Changes that touch stored data (play format, tables, columns) must be safe for the live database:
  - additive only (new optional fields, `ADD COLUMN IF NOT EXISTS`), never rename or drop;
  - old open tabs keep saving after a deploy, so the server must accept the old format and new code must read old plays;
  - test against a Neon branch first, and make a backup branch of production in Neon right before deploying.
  - the play format is versioned in `src/lib/schema.ts` (like a pydantic model): bump `SCHEMA_VERSION` and add one migration from the previous version; never edit or remove old migrations. Plays are upgraded when read and only rewritten when someone saves.
  - unknown fields are kept everywhere (editor state, PUT, and `data || new` in SQL), so an older app version never drops what a newer one wrote.
  - opening or watching a play must never write to it: the editor only saves real changes.
- Saves carry `rev` (the play's `revision` the editor built on; the column is bumped on every save); the API answers 409 instead of overwriting a newer save. Tabs from before revisions send no `rev` and simply save. Keep that.
- The editor saves one request at a time and compares what it shows with what the server confirmed after each response; every way out (app links, "Ladda om", closing the tab) saves first.
- Saves are validated at every level by `parsePlayData` (`src/lib/schema.ts`), which accepts older optional fields and keeps unknown ones.
- Plays are built in order from step 1 and nobody teleports: a player stands where his runs took him. Only a player who hasn't skated yet can be dragged, and then from step 1 up to his first run (`placeFromStart`). New steps come only from "+ Steg" (`stepAfter`), and only the last step can be removed.
- Local dev without login: `DEV_NO_LOGIN=1` in `.env.local` (`src/lib/session.ts`). Only works in `npm run dev` with the file store; never add it on Vercel.
