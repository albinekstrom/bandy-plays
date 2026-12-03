import { test, before } from "node:test";
import assert from "node:assert/strict";

/* A team's access (access.ts): every status at and around its last day, the default trial,
   the operator's status actions, and the log filter's dates. Pure functions only. */
let A: typeof import("../src/lib/access");
let F: typeof import("../src/app/platform/logg/filter");
before(async () => {
  delete process.env.DATABASE_URL;
  A = await import("../src/lib/access");
  F = await import("../src/app/platform/logg/filter");
});

const TODAY = "2026-12-03";
const at = (status: import("../src/lib/access").Status, ends: string | null) => A.accessOf({ status, ends }, TODAY);

test("access: dated statuses give full access through their last day, then read-only", () => {
  for (const s of ["trial", "paid", "due", "cancelled", "free"] as const) {
    assert.equal(at(s, "2026-12-04").write, true, s + " tomorrow");
    assert.equal(at(s, TODAY).write, true, s + " today (the last day counts)");
    assert.equal(at(s, "2026-12-02").write, false, s + " yesterday");
    assert.equal(at(s, "2025-01-01").write, false, s + " long ago");
  }
  assert.equal(at("ended", "2030-01-01").write, false); // ended is read-only whatever the date
  assert.equal(at("ended", null).write, false);
});

test("access: without a date only paid and free stay open; trial, due and cancelled are read-only", () => {
  assert.equal(at("free", null).write, true);
  assert.equal(at("paid", null).write, true);
  for (const s of ["trial", "due", "cancelled", "ended"] as const) assert.equal(at(s, null).write, false, s);
  // a damaged date counts as none, an unknown status as no access
  assert.equal(at("trial", "2026-13-40").write, false);
  assert.equal(at("free", "not a date").write, true);
  assert.equal(A.accessOf({ status: "gold" as never, ends: null }, TODAY).write, false);
});

test("access: banners: the trial's last 7 days, payment due within the grace, read-only", () => {
  assert.equal(at("trial", "2026-12-10").banner, null); // 7 days left: not yet
  assert.equal(at("trial", "2026-12-09").banner, "trial"); // 6 days left
  assert.equal(at("trial", "2026-12-09").daysLeft, 6);
  assert.equal(at("trial", TODAY).banner, "trial");
  assert.equal(at("trial", TODAY).daysLeft, 0);
  assert.equal(at("trial", "2026-12-02").banner, "readOnly");
  assert.equal(at("due", "2026-12-17").banner, "due");
  assert.equal(at("due", "2026-12-02").banner, "readOnly");
  assert.equal(at("paid", "2027-06-30").banner, null);
  assert.equal(at("cancelled", "2026-12-31").banner, null); // full access until then, nothing to say
  assert.equal(at("free", null).banner, null);
  assert.equal(at("ended", null).banner, "readOnly");
});

test("access: a team without a stored status is on a 30-day trial from the day it was made (Stockholm)", () => {
  assert.deepEqual(A.defaultPlan("2026-12-01T10:00:00.000Z"), { status: "trial", ends: "2026-12-31" });
  // 23:30 UTC on 30 Nov is already 1 Dec in Stockholm
  assert.deepEqual(A.defaultPlan("2026-11-30T23:30:00.000Z"), { status: "trial", ends: "2026-12-31" });
  assert.equal(A.accessOf(A.defaultPlan("2026-11-03T12:00:00.000Z"), TODAY).write, true); // ends 3 Dec: the last day
  assert.equal(A.accessOf(A.defaultPlan("2026-11-02T12:00:00.000Z"), TODAY).write, false);
});

test("access: today and day arithmetic in Stockholm, across DST and month ends", () => {
  assert.equal(A.todayIn(new Date("2026-12-03T22:59:00Z")), "2026-12-03");
  assert.equal(A.todayIn(new Date("2026-12-03T23:00:00Z")), "2026-12-04"); // CET = UTC+1
  assert.equal(A.todayIn(new Date("2026-06-30T22:00:00Z")), "2026-07-01"); // CEST = UTC+2
  assert.equal(A.addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(A.addDays("2026-03-28", 2), "2026-03-30"); // over the DST change
  assert.equal(A.daysBetween("2026-03-28", "2026-03-30"), 2);
  assert.equal(A.stockholmStart("2026-12-03"), "2026-12-02T23:00:00.000Z");
  assert.equal(A.stockholmStart("2026-07-01"), "2026-06-30T22:00:00.000Z");
  assert.ok(A.isDate("2028-02-29") && !A.isDate("2027-02-29") && !A.isDate("2026-1-1") && !A.isDate(null));
});

test("status actions: extend, dates, due with its grace, cancel, end, free", () => {
  const trial = { status: "trial" as const, ends: "2026-12-10" };
  const plan = (...a: Parameters<typeof A.nextPlan>) => { const r = A.nextPlan(...a); return r.ok ? r.plan : r.problem; };
  // extend from the trial's last day while it is ahead, else from today
  assert.deepEqual(plan("extend", trial, { days: 14 }, TODAY), { status: "trial", ends: "2026-12-24" });
  assert.deepEqual(plan("extend", { status: "trial", ends: "2026-11-01" }, { days: 7 }, TODAY), { status: "trial", ends: "2026-12-10" });
  assert.deepEqual(plan("extend", { status: "ended", ends: null }, { days: 30 }, TODAY), { status: "trial", ends: "2027-01-02" });
  assert.equal(plan("extend", trial, { days: 5 }, TODAY), "invalid"); // only 7, 14, 30
  // extend keeps any other status and moves its own end date; without one there is nothing to extend
  assert.deepEqual(plan("extend", { status: "paid", ends: "2027-06-30" }, { days: 30 }, TODAY), { status: "paid", ends: "2027-07-30" });
  assert.deepEqual(plan("extend", { status: "free", ends: "2026-11-30" }, { days: 7 }, TODAY), { status: "free", ends: "2026-12-10" });
  assert.deepEqual(plan("extend", { status: "cancelled", ends: "2026-12-05" }, { days: 7 }, TODAY), { status: "cancelled", ends: "2026-12-12" });
  assert.equal(plan("extend", { status: "paid", ends: null }, { days: 7 }, TODAY), "noEnd");
  assert.equal(plan("extend", { status: "free", ends: null }, { days: 7 }, TODAY), "noEnd");
  assert.deepEqual(plan("trial-date", trial, { date: "2027-01-15" }, TODAY), { status: "trial", ends: "2027-01-15" });
  assert.deepEqual(plan("paid", trial, { date: "2027-06-30" }, TODAY), { status: "paid", ends: "2027-06-30" });
  assert.equal(plan("paid", trial, { date: null }, TODAY), "invalid");
  assert.equal(plan("paid", trial, { date: "30/6" }, TODAY), "invalid");
  // a date by hand: today is fine, yesterday is not
  assert.deepEqual(plan("paid", trial, { date: TODAY }, TODAY), { status: "paid", ends: TODAY });
  for (const a of ["trial-date", "paid", "cancel", "free"]) assert.equal(plan(a, trial, { date: A.addDays(TODAY, -1) }, TODAY), "past", a);
  assert.deepEqual(plan("due", trial, {}, TODAY), { status: "due", ends: A.addDays(TODAY, A.GRACE_DAYS) });
  // due again would restart the grace
  assert.equal(plan("due", { status: "due", ends: A.addDays(TODAY, 3) }, {}, TODAY), "alreadyDue");
  assert.deepEqual(plan("cancel", trial, { date: "2026-12-31" }, TODAY), { status: "cancelled", ends: "2026-12-31" });
  assert.equal(plan("cancel", trial, {}, TODAY), "invalid");
  assert.deepEqual(plan("end", trial, {}, TODAY), { status: "ended", ends: null });
  assert.deepEqual(plan("free", trial, { date: null }, TODAY), { status: "free", ends: null });
  assert.deepEqual(plan("free", trial, { date: "2027-01-01" }, TODAY), { status: "free", ends: "2027-01-01" });
  assert.equal(plan("delete", trial, {}, TODAY), "invalid");
  // marked due: full access through the grace, then read-only
  const due = plan("due", trial, {}, TODAY) as { status: "due"; ends: string };
  assert.equal(A.accessOf(due, A.addDays(TODAY, A.GRACE_DAYS)).write, true);
  assert.equal(A.accessOf(due, A.addDays(TODAY, A.GRACE_DAYS + 1)).write, false);
});

test("log filter: known events only, dates as Stockholm days (to inclusive), pages from 1", () => {
  const r = F.logFilter({ event: "team-status", name: " Anna ", from: "2026-12-01", to: "2026-12-03", page: "3" });
  assert.deepEqual(r.form, { event: "team-status", name: "anna", from: "2026-12-01", to: "2026-12-03" });
  assert.deepEqual(r.filter, { event: "team-status", name: "anna", from: "2026-11-30T23:00:00.000Z", to: "2026-12-03T23:00:00.000Z" });
  assert.equal(r.page, 3);
  const bad = F.logFilter({ event: "drop table", from: "igår", to: "2026-02-30", page: "-4" });
  assert.deepEqual(bad.filter, { event: null, name: null, from: null, to: null });
  assert.equal(bad.page, 1);
  assert.equal(F.logQuery({ event: "", name: "anna" }, 2), "?name=anna&page=2");
  assert.equal(F.logQuery({ event: "" }), "");
});

test("CSV fields are quoted and never start a formula", () => {
  assert.equal(F.csvField('a "b", c'), '"a ""b"", c"');
  assert.equal(F.csvField("=HYPERLINK(1)"), `"'=HYPERLINK(1)"`);
  assert.equal(F.csvField("-1"), `"'-1"`);
  assert.equal(F.csvField(null), '""');
  assert.equal(F.csvField({ team: "x" }), '"{""team"":""x""}"');
});
