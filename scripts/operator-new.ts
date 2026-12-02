/* Make the operator account for /platform (role "operator"), once.
   Usage: npm run operator:new -- <name>
   Asks for the password on the terminal (not echoed, twice), checks it like any new password,
   hashes it with scrypt and adds the account through the users store: Postgres when
   DATABASE_URL is set in this shell's environment, else the local file store (.data/).
   Refuses if the name exists. Then set SUPER_ADMIN=<name> and SUPER_ADMIN_TOTP (npm run
   totp:new -- <name>) where the app runs. Runs under --conditions react-server (package.json),
   since the store is server-only.
   Against production only after the version with /platform is deployed: older versions
   don't know the role "operator" (they would treat the account as an ordinary one). */
import { usersReady, hashPassword, NAME_RE, TEAM_NAME, SEED_NAME, OPERATOR } from "../src/lib/users";
import { passwordProblem } from "../src/lib/password";
import { dictOf } from "../src/lib/i18n";

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

/** One line from the terminal without echo. */
function askHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) fail("operator:new needs a terminal (the password is read without echo)");
  process.stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise(resolve => {
    let s = "";
    const done = (value: string | null) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      if (value == null) fail("cancelled");
      resolve(value);
    };
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n") return done(s);
        if (c === "\u0003" || c === "\u0004") return done(null); // Ctrl-C, Ctrl-D
        if (c === "\u007f" || c === "\b") s = s.slice(0, -1);
        else if (c >= " ") s += c;
      }
    };
    stdin.on("data", onData);
  });
}

async function main() {
  const name = process.argv[2]?.trim().toLowerCase();
  if (!name || process.argv.length > 3) fail("usage: npm run operator:new -- <name>\n(against production only after the version with /platform is deployed: older versions don't know the role)");
  if (!NAME_RE.test(name)) fail("the name must be 2-20 small letters (a-z, å, ä, ö)");
  if (name === TEAM_NAME || name === SEED_NAME) fail(`"${name}" is reserved for the team`);
  console.log(`Store: ${process.env.DATABASE_URL ? "Postgres (DATABASE_URL)" : "local files (.data/)"}`);
  const u = await usersReady();
  if (await u.account(name)) fail(`an account named "${name}" exists already: nothing changed`);
  const t = dictOf("en");
  const pass = await askHidden(`Password for ${name}: `);
  const bad = passwordProblem(pass, name, t);
  if (bad) fail(bad);
  if ((await askHidden("Again: ")) !== pass) fail(t.errors.passwordsDiffer);
  const version = await u.add(name, await hashPassword(pass), OPERATOR);
  if (version == null) fail(`an account named "${name}" exists already: nothing changed`);
  console.log(`Operator "${name}" made.`);
  const env = process.env.SUPER_ADMIN?.trim().toLowerCase();
  if (env !== name) console.log(`Set SUPER_ADMIN=${name} (and SUPER_ADMIN_TOTP, see npm run totp:new) where the app runs.`);
}

main().catch(e => fail(e instanceof Error ? e.message : String(e)));
