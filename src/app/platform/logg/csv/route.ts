import { currentOperator } from "@/lib/platform";
import { platformLog } from "@/lib/platformlog";
import { todayIn } from "@/lib/access";
import { csvField, logFilter, CSV_MAX } from "../filter";

/* The audit log as CSV, with the log page's filter (operator only; anyone else gets the same
   404 as an unknown path). UTF-8 with a BOM, so a spreadsheet reads å, ä, ö. */
export async function GET(req: Request) {
  if (!(await currentOperator())) return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain" } });
  const { filter } = logFilter(Object.fromEntries(new URL(req.url).searchParams));
  const rows = await platformLog().query(filter, CSV_MAX, 0);
  const lines = [["id", "at", "event", "name", "detail", "ip_hash"].join(",")];
  for (const e of rows) lines.push([e.id, e.at, e.event, e.name, e.detail, e.ipHash].map(csvField).join(","));
  return new Response("﻿" + lines.join("\r\n") + "\r\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="lovtac-logg-${todayIn()}.csv"`,
      "cache-control": "no-store",
    },
  });
}
