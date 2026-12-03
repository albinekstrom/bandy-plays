/* Dump all plays to a JSON file (recovery fields only; share links are deliberately not exported).
   Each play keeps its team_id (null = the first team, src/lib/teams.ts); the clubs, teams and
   memberships are exported with them, so a restore can put every play back in its team.
   Works on a database from before teams too (team_id null, no team tables).
   Usage: DATABASE_URL='postgres://...' npx tsx scripts/export-plays.ts [--out <file>]
   Without --out the file goes to the OS temp directory (outside the repo); the path is printed.
   Read-only: only SELECTs. The output contains the club's plays; keep it private and never commit it. */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { neon } from "@neondatabase/serverless";

function outPath() {
  const args = process.argv.slice(2);
  const i = args.indexOf("--out");
  if (i >= 0) {
    const given = args[i + 1];
    if (!given || given.startsWith("--")) throw new Error("--out needs a file path");
    return resolve(given);
  }
  if (args.length) throw new Error(`unknown arguments: ${args.join(" ")} (use --out <file>)`);
  return join(tmpdir(), `plays-export-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.json`);
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const out = outPath();
  const sql = neon(url);
  const exists = async (table: string, column?: string) => ((column
    ? await sql`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = ${column}`
    : await sql`SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ${table}`) as unknown[]).length > 0;
  const rows = (await exists("plays", "team_id"))
    ? await sql`SELECT id, name, data, tags, revision, updated_at, team_id FROM plays ORDER BY updated_at`
    : await sql`SELECT id, name, data, tags, revision, updated_at, NULL::text AS team_id FROM plays ORDER BY updated_at`;
  const teams = (await exists("teams")) ? {
    clubs: await sql`SELECT id, name, country, created_at FROM clubs ORDER BY created_at, id`,
    teams: await sql`SELECT id, name, club_id, sport, created_at FROM teams ORDER BY created_at, id`,
    memberships: await sql`SELECT name, team_id, role, created_at FROM memberships ORDER BY team_id, name`,
  } : null;
  writeFileSync(out, JSON.stringify({ exportedAt: new Date().toISOString(), count: rows.length, plays: rows, teams }, null, 2), { mode: 0o600 });
  console.log(`Wrote ${rows.length} plays${teams ? ` (${teams.teams.length} teams)` : ""} to ${out}`);
}

main().catch(err => {
  console.error("Export failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
