/* Dump all plays to a JSON file (recovery fields only; share links are deliberately not exported).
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
  const rows = await sql`SELECT id, name, data, tags, revision, updated_at FROM plays ORDER BY updated_at`;
  writeFileSync(out, JSON.stringify({ exportedAt: new Date().toISOString(), count: rows.length, plays: rows }, null, 2), { mode: 0o600 });
  console.log(`Wrote ${rows.length} plays to ${out}`);
}

main().catch(err => {
  console.error("Export failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
