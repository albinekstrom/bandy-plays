import { test, before } from "node:test";
import assert from "node:assert/strict";

/* A team's plan (access.ts): premium for every status at and around its last day, older
   statuses, the coaches' notices, the operator's status actions, and the log filter's dates.
   Pure functions only. */
let A: typeof import("../src/lib/access");
let F: typeof import("../src/app/platform/logg/filter");
before(async () => {
  delete process.env.DATABASE_URL;
  A = await import("../src/lib/access");
  F = await import("../src/app/platform/logg/filter");
});

const TODAY = "2026-12-03";
const at = (status: string, ends: string | null) => A.premiumOf({ status, ends }, TODAY);

test("premium: Gratis never; Stripe's premium always; the operator's gift for good or through its date", () => {
  assert.equal(at("basic", null).premium, false);
  assert.equal(at("basic", "2030-01-01").premium, false);
  assert.equal(at("premium", null).premium, true);
  assert.equal(at("premium", "2020-01-01").premium, true); // Stripe says when it ends, not a date
  assert.equal(at("gift", null).premium, true);
  assert.equal(at("gift", TODAY).premium, true); // the last day counts
  assert.equal(at("gift", "2026-12-02").premium, false);
  assert.equal(at("gift", "not a date").premium, true); // a damaged date counts as none: for good
});

test("premium: cancelled, past_due and trial run through their last day, then Gratis; without a date: none", () => {
  for (const s of ["cancelled", "past_due", "trial"]) {
    assert.equal(at(s, "2026-12-04").premium, true, s + " tomorrow");
    assert.equal(at(s, TODAY).premium, true, s + " today");
    assert.equal(at(s, "2026-12-02").premium, false, s + " yesterday");
    assert.equal(at(s, null).premium, false, s + " without a date");
    assert.equal(at(s, "2026-13-40").premium, false, s + " damaged date");
  }
  // the grace after a failed payment: GRACE_DAYS from the day it failed
  const failed = { status: "past_due", ends: A.addDays(TODAY, A.GRACE_DAYS) };
  assert.equal(A.GRACE_DAYS, 7);
  assert.equal(A.premiumOf(failed, A.addDays(TODAY, A.GRACE_DAYS)).premium, true);
  assert.equal(A.premiumOf(failed, A.addDays(TODAY, A.GRACE_DAYS + 1)).premium, false);
});

test("premium: older statuses read sensibly, unknown ones are Gratis", () => {
  assert.equal(A.normalStatus("free"), "gift");
  assert.equal(A.normalStatus("paid"), "gift");
  assert.equal(A.normalStatus("due"), "past_due");
  assert.equal(A.normalStatus("ended"), "basic");
  assert.equal(A.normalStatus("gold"), "basic");
  assert.equal(A.normalStatus("trial"), "trial");
  assert.deepEqual([at("free", null).premium, at("free", null).status], [true, "gift"]); // the first team's old row
  assert.equal(at("paid", "2027-06-30").premium, true);
  assert.equal(at("paid", "2026-12-01").premium, false);
  assert.equal(at("due", "2026-12-10").premium, true);
  assert.equal(at("ended", null).premium, false);
  assert.deepEqual(A.DEFAULT_PLAN, { status: "basic", ends: null });
});

test("premium: notices: a failed payment within the grace, a trial's last 7 days; nothing else", () => {
  assert.equal(at("past_due", "2026-12-09").notice, "pastDue");
  assert.equal(at("past_due", "2026-12-02").notice, null); // run out: Gratis, nothing to say
  assert.equal(at("trial", "2026-12-10").notice, null); // 7 days left: not yet
  assert.equal(at("trial", "2026-12-09").notice, "trial");
  assert.equal(at("trial", "2026-12-09").daysLeft, 6);
  assert.equal(at("trial", TODAY).daysLeft, 0);
  for (const s of ["basic", "premium", "gift"]) assert.equal(at(s, null).notice, null, s);
  assert.equal(at("cancelled", "2026-12-05").notice, null);
});

test("dates: today and day arithmetic in Stockholm, across DST and month ends", () => {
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

test("operator's status actions: extend, trial, gift, basic", () => {
  const plan = (...a: Parameters<typeof A.nextPlan>) => { const r = A.nextPlan(...a); return r.ok ? r.plan : r.problem; };
  const trial = { status: "trial" as const, ends: "2026-12-10" };
  // extend a dated premium from its last day; Gratis (or a premium run out) gets a trial from today
  assert.deepEqual(plan("extend", trial, { days: 14 }, TODAY), { status: "trial", ends: "2026-12-24" });
  assert.deepEqual(plan("extend", { status: "trial", ends: "2026-11-01" }, { days: 7 }, TODAY), { status: "trial", ends: "2026-12-10" });
  assert.deepEqual(plan("extend", A.DEFAULT_PLAN, { days: 30 }, TODAY), { status: "trial", ends: "2027-01-02" });
  assert.deepEqual(plan("extend", { status: "gift", ends: "2026-12-05" }, { days: 7 }, TODAY), { status: "gift", ends: "2026-12-12" });
  assert.deepEqual(plan("extend", { status: "cancelled", ends: "2026-12-05" }, { days: 7 }, TODAY), { status: "cancelled", ends: "2026-12-12" });
  assert.deepEqual(plan("extend", { status: "past_due", ends: "2026-12-05" }, { days: 7 }, TODAY), { status: "past_due", ends: "2026-12-12" });
  assert.equal(plan("extend", trial, { days: 5 }, TODAY), "invalid"); // only 7, 14, 30
  assert.equal(plan("extend", { status: "premium", ends: null }, { days: 7 }, TODAY), "noEnd");
  assert.equal(plan("extend", { status: "gift", ends: null }, { days: 7 }, TODAY), "noEnd");
  // a trial through a date; a gift through a date or for good; back to Gratis
  assert.deepEqual(plan("trial", A.DEFAULT_PLAN, { date: "2027-01-15" }, TODAY), { status: "trial", ends: "2027-01-15" });
  assert.equal(plan("trial", A.DEFAULT_PLAN, { date: null }, TODAY), "invalid");
  assert.equal(plan("trial", A.DEFAULT_PLAN, { date: "30/6" }, TODAY), "invalid");
  assert.deepEqual(plan("trial", A.DEFAULT_PLAN, { date: TODAY }, TODAY), { status: "trial", ends: TODAY });
  assert.deepEqual(plan("gift", trial, { date: null }, TODAY), { status: "gift", ends: null });
  assert.deepEqual(plan("gift", trial, { date: "2027-01-01" }, TODAY), { status: "gift", ends: "2027-01-01" });
  for (const a of ["trial", "gift"]) assert.equal(plan(a, trial, { date: A.addDays(TODAY, -1) }, TODAY), "past", a);
  assert.deepEqual(plan("basic", { status: "gift", ends: null }, {}, TODAY), { status: "basic", ends: null });
  for (const a of ["paid", "due", "cancel", "end", "free", "delete"]) assert.equal(plan(a, trial, {}, TODAY), "invalid", a); // the old actions are gone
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
