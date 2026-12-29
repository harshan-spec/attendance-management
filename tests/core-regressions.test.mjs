import assert from "node:assert/strict";
import test from "node:test";
import * as attendance from "../lib/attendance.ts";
import { safeLoginRedirect } from "../lib/auth-redirect.ts";
import { isCollegeEmail } from "../lib/college-email.ts";
import { getTargetPlan } from "../app/attendance-calculator/target-plan.ts";
import { canLoadCalculatorAd } from "../app/attendance-calculator/ad-eligibility.ts";
import eligibility, { config } from "../netlify/edge-functions/calculator-ad-eligibility.js";

const calculatorOrigin = "https://attendly-svce.netlify.app";
const production = { context: "production", published: true };

test("only a published production request located in India by Netlify can enable ads", async () => {
  const request = new Request(calculatorOrigin + config.path + "?country=IN", {
    headers: { cookie: "nf_country=IN", "x-country": "IN", "accept-language": "en-IN" },
  });
  for (const [code, deploy, expected] of [
    ["IN", production, true], ["US", production, false], ["GB", production, false],
    ["in", production, false], ["", production, false], [undefined, production, false],
    ["IN", { context: "deploy-preview", published: true }, false],
    ["IN", { context: "production", published: false }, false], ["IN", undefined, false],
  ]) {
    const response = eligibility(request, { deploy, geo: code ? { country: { code } } : undefined });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("netlify-cdn-cache-control"), "no-store");
    assert.equal(await response.json(), expected);
  }
});

test("calculator checks each visit without credentials or a shared location decision", async (t) => {
  const signal = new AbortController().signal;
  const countries = ["IN", "FR", undefined];
  const lookup = t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(path, config.path);
    assert.equal(config.method, "GET");
    assert.deepEqual(options, { cache: "no-store", credentials: "omit", mode: "same-origin", redirect: "error", signal });
    return eligibility(new Request(calculatorOrigin + path), { deploy: production, geo: { country: { code: countries.shift() } } });
  });
  for (const other of ["https://deploy-preview-1--attendly-svce.netlify.app", "https://attendance-management-beta-flax.vercel.app", "http://localhost:3000"]) {
    assert.equal(await canLoadCalculatorAd(calculatorOrigin, other, signal), false);
    assert.equal(await canLoadCalculatorAd(other, other, signal), false);
    assert.equal(await canLoadCalculatorAd(other, calculatorOrigin, signal), false);
  }
  assert.equal(lookup.mock.callCount(), 0);
  for (const expected of [true, false, false]) {
    assert.equal(await canLoadCalculatorAd(calculatorOrigin, calculatorOrigin, signal), expected);
  }
  assert.equal(lookup.mock.callCount(), 3);
});

test("failed, malformed and cancelled location checks keep ads disabled", async (t) => {
  const controller = new AbortController();
  const lookup = t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  const check = () => canLoadCalculatorAd(calculatorOrigin, calculatorOrigin, controller.signal);
  assert.equal(await check(), false);
  for (const response of [
    Response.json(true, { status: 500 }), new Response("true"), Response.json("true"),
    Response.json({ allowed: true }), new Response("invalid", { headers: { "Content-Type": "application/json" } }),
  ]) {
    lookup.mock.mockImplementation(async () => response);
    assert.equal(await check(), false);
  }
  lookup.mock.mockImplementation(async () => Response.json(true));
  const pending = check();
  controller.abort();
  assert.equal(await pending, false);
});

test("public calculator compares exact counts before rounding the displayed percentage", () => {
  for (const [a, c, target] of [[29, 100, 29], [58, 100, 58], [3, 4, 75], [4, 5, 80], [2901, 10000, 29.01]]) {
    assert.deepEqual(getTargetPlan(a, c, target), { meets: true, canMiss: 0n });
  }
  assert.deepEqual(getTargetPlan(74999, 100000, 75), { meets: false, mustAttend: 4n });
  assert.deepEqual(getTargetPlan(28, 100, 29), { meets: false, mustAttend: 2n });
  assert.deepEqual(getTargetPlan(30, 100, 29), { meets: true, canMiss: 3n });
  assert.deepEqual(getTargetPlan(30, 50, 75), { meets: false, mustAttend: 30n });
  assert.deepEqual(getTargetPlan(42, 50, 75), { meets: true, canMiss: 6n });
});

test("public calculator handles zero and perfect targets and large future counts", () => {
  assert.deepEqual(getTargetPlan(0, 5, 0), { meets: true, canMiss: null });
  assert.deepEqual(getTargetPlan(5, 5, 100), { meets: true, canMiss: 0n });
  assert.deepEqual(getTargetPlan(4, 5, 100), { meets: false, mustAttend: null });
  assert.deepEqual(getTargetPlan(0, Number.MAX_SAFE_INTEGER, 99.99),
    { meets: false, mustAttend: BigInt(Number.MAX_SAFE_INTEGER) * 9999n });
});

test("invalid or empty period counts and invalid targets produce no plan", () => {
  for (const entry of [[0, 0, 75], [-1, 5, 75], [6, 5, 75], [1.5, 5, 75], [1, 2.5, 75],
    [NaN, 4, 75], [1, Infinity, 75], [1, 2 ** 53, 75], [null, 1, 75], [1, 2, null],
    [1, 2, NaN], [1, 2, Infinity], [1, 2, -1], [1, 2, 101], [1, 2, 75.001]]) {
    assert.equal(getTargetPlan(...entry), null);
  }
});

test("future counts give the first recovery period or the last allowable absence", () => {
  for (let c = 1; c <= 40; c++) for (let a = 0; a <= c; a++) {
    for (const units of [1, 2900, 6667, 7500, 8000, 9999]) {
      const plan = getTargetPlan(a, c, units / 100);
      const meets = (present, total) => present * 10000 >= units * total;
      assert.equal(plan.meets, meets(a, c));
      if (plan.meets) {
        const n = Number(plan.canMiss);
        assert.ok(meets(a, c + n) && !meets(a, c + n + 1));
      } else {
        const n = Number(plan.mustAttend);
        assert.ok(meets(a + n, c + n) && !meets(a + n - 1, c + n - 1));
      }
    }
  }
});

test("signup accepts only the exact college domain", () => {
  for (const email of ["student@svce.ac.in", "STUDENT@SVCE.AC.IN", " student@svce.ac.in "]) assert.equal(isCollegeEmail(email), true);
  for (const email of ["student@gmail.com", "student@svce.ac.in.evil.com", "student@evil-svce.ac.in", "student@dept.svce.ac.in", "student@@svce.ac.in", "@svce.ac.in", "student name@svce.ac.in", ""]) assert.equal(isCollegeEmail(email), false);
});

test("overall attendance weights periods and keeps subject totals separate", () => {
  const records = [
    { subjectId: "a", periods: 1, attended: 1 },
    { subjectId: "b", periods: 9, attended: 6 },
  ];
  assert.equal(attendance.getTotals(records).percentage, 70);
  assert.equal(attendance.getSubjectTotals(records, "a").percentage, 100);
  assert.equal(attendance.getHealth(75, 75), "watch");
  assert.equal(attendance.getHealth(79.99, 80), "critical");
  assert.equal(attendance.getHealth(null, 75), "empty");
});

test("planner required attendance and safe absences match integer period arithmetic", () => {
  for (let conducted = 0; conducted <= 40; conducted++) {
    for (let attended = 0; attended <= conducted; attended++) {
      const totals = { attended, conducted, percentage: conducted ? attended / conducted * 100 : null };
      for (const target of [75, 80, 100]) {
        let consecutive = null;
        for (let count = 0; count <= 160; count++) {
          if (conducted + count > 0 && (attended + count) * 100 >= target * (conducted + count)) { consecutive = count; break; }
        }
        assert.equal(attendance.classesNeeded(totals, target), consecutive);
        let missed = 0;
        while (conducted + missed + 1 > 0 && attended * 100 >= target * (conducted + missed + 1)) missed++;
        assert.equal(attendance.classesThatCanBeMissed(totals, target), missed);
        for (let upcoming = 1; upcoming <= 15; upcoming++) {
          let required = null;
          for (let count = 0; count <= upcoming; count++) {
            if ((attended + count) * 100 >= target * (conducted + upcoming)) { required = count; break; }
          }
          const result = attendance.classesToAttendWithinUpcoming(totals, target, upcoming);
          if (required === null) assert.ok(result > upcoming);
          else assert.equal(result, required);
        }
      }
    }
  }
});

test("login redirects stay inside Attendly, including backslash URL variants", () => {
  const origin = "https://attendance-management-beta-flax.vercel.app";
  for (const path of [null, "", "https://example.com", "//example.com", "/\\example.com", "javascript:alert(1)", "/\n/example.com"]) {
    assert.equal(safeLoginRedirect(path, origin), "/dashboard");
  }
  assert.equal(safeLoginRedirect("/dashboard?view=planner#forecast", origin), "/dashboard?view=planner#forecast");
});
import { calculateInternal, validateInternalMarks } from "../lib/internal-marks.ts";
import { readFileSync } from "node:fs";

test("exact internal pass marks count as passing without rounding up lower grades", () => {
  for (const [type, marks, boundary] of [
    ["theory-practices", {cat1:24,cat2:24,cat3:24,assignment1:34,assignment2:34,assignment3:34}, 27],
    ["theory", {cat1:28.75,cat2:28.75,cat3:28.75,assignment1:28.75,assignment2:28.75,assignment3:28.75}, 23],
    ["laboratory", {cat1:30,cat2:30,cat3:30,model:30}, 30],
  ]) {
    const result = calculateInternal(type, marks);
    assert.equal(result.score, boundary);
    assert.equal(result.passed, true);
    assert.equal(calculateInternal(type, {...marks, cat1:marks.cat1-0.01}).passed, false);
    assert.equal(calculateInternal(type, {...marks, cat1:undefined}).passed, null);
    assert.equal(validateInternalMarks(type, {...marks, cat1:51}), false);
  }
});

test("leave counts each date once, excludes elapsed dates and subtracts recorded lab hours", () => {
  const schedule = [
    {weekday:1,subjectId:"lab",hour:1}, {weekday:1,subjectId:"lab",hour:2},
    {weekday:2,subjectId:"math",hour:8},
  ];
  const records = [
    {date:"2027-01-04",subjectId:"lab",periods:1,attended:1},
    {date:"2027-01-03",subjectId:"math",periods:4,attended:3},
  ];
  const plan = attendance.getDateProjection("2027-01-04", ["2027-01-11","2027-01-03","2027-01-04","2027-01-10","2027-01-04"].map(date => ({date, choice:"leave"})), schedule, records);
  assert.deepEqual(plan.days.map(day => day.remaining), [1,0,2]);
  assert.equal(plan.leaving.get("lab"), 3);
  assert.equal(plan.otherPeriods.get("math"), 1);
  assert.equal(attendance.projectSubjectDates(attendance.getSubjectTotals(records,"lab"),0,plan.leaving.get("lab")),25);
  assert.equal(attendance.projectSubjectDates(attendance.getTotals([]),0,0),null);
});

test("mixed date choices give one forecast and exclude gaps unless requested", () => {
  const schedule = [1,2,3].map(weekday => ({weekday,subjectId:"math",hour:1}));
  const choices = [{date:"2027-01-04",choice:"attend"},{date:"2027-01-06",choice:"leave"}];
  const totals = attendance.getTotals([{periods:10,attended:8}]);
  const plan = attendance.getDateProjection("2027-01-04",choices,schedule,[]);
  const attend = plan.attending.get("math");
  const leave = plan.leaving.get("math");
  assert.equal(attend,1);
  assert.equal(leave,1);
  assert.equal(attendance.projectSubjectDates(totals,attend,leave),75);
  assert.equal(attendance.projectSubjectDates(totals,attend+plan.otherPeriods.get("math"),leave),10/13*100);
  const edited = attendance.getDateProjection("2027-01-04", [...choices,{date:"2027-01-06",choice:"attend"}],schedule,[]);
  assert.equal(edited.leaving.size,0);
  assert.equal(attendance.projectSubjectDates(totals,edited.attending.get("math"),0),10/12*100);
});

test("working-day estimates match daily counts across weekends, year changes and leap days", () => {
  const schedule = [1,2,3,4,5].map(weekday => ({weekday, subjectId:"a", hour:1}));
  for (let start=0; start<7; start++) {
    const day = new Date(2027,11,25+start,12);
    const today = attendance.dateKey(day);
    let count = 0;
    for (let offset=0; offset<100; offset++,day.setDate(day.getDate()+1)) {
      const missed = Number(day.getDay() >= 1 && day.getDay() <= 5);
      const plan = attendance.getDateProjection(today,[{date:attendance.dateKey(day),choice:"leave"}],schedule,[]);
      assert.equal(plan.otherPeriods.get("a"),count);
      assert.equal(plan.leaving.get("a") ?? 0,missed);
      count += missed;
    }
  }
});

test("bundled schedules have two consistent Monday-Friday batches and known subject codes", () => {
  const templates = JSON.parse(readFileSync(new URL("../lib/college-timetable-data.json", import.meta.url)));
  assert.ok(Object.keys(templates).length);
  for (const [key, template] of Object.entries(templates)) {
    assert.equal(template.batches.length,2,key);
    for (const week of template.batches) {
      assert.equal(week.length,5,key);
      for (const day of week) {
        assert.equal(day.length,template.batches[0][0].length,key);
        assert.ok(day.length > 0 && day.length <= 8,key);
        for (const code of day) if (code) assert.ok(template.subjects[code]?.trim(),key);
      }
    }
  }
});
