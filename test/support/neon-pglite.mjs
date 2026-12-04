// For tests only: a stand-in for @neondatabase/serverless's neon() with the same tagged
// template and sql.transaction([...]), run on an in-process Postgres (PGlite). Installed by
// test/neon-sql.test.ts with a module hook, so the Neon code paths run against real SQL.
import { PGlite } from "@electric-sql/pglite";

export const pg = (globalThis.__pglite ??= new PGlite());

function query(strings, values) {
  let text = "";
  strings.forEach((s, i) => { text += s; if (i < values.length) text += "$" + (i + 1); });
  return { text, params: values };
}

export function neon() {
  const sql = (strings, ...values) => {
    const q = query(strings, values);
    // runs when awaited (or .catch()ed, as neon's query promise); inside sql.transaction() only
    // the text and params are used
    const run = () => pg.query(q.text, q.params).then(r => r.rows);
    return { ...q, then: (ok, fail) => run().then(ok, fail), catch: fail => run().catch(fail) };
  };
  sql.transaction = qs => pg.transaction(async tx => {
    const out = [];
    for (const q of qs) out.push((await tx.query(q.text, q.params)).rows);
    return out;
  });
  return sql;
}
