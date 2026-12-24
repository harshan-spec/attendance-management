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
