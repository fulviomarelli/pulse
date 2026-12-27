import { describe, expect, it } from "vitest";
import { isoEpochDay } from "../scoring/baselines";
import {
  azmLnHr,
  bloodPressureLnHr,
  circularMidpointSd,
  expectedVo2max,
  healthspan,
  healthspanConfig,
  referenceProfile,
  restingHrLnHr,
  simulateHealthAge,
  sleepHoursLnHr,
  sleepRegularityLnHr,
  stepsLnHr,
  strengthLnHr,
  type HealthspanDay,
  type HealthspanProfile,
} from "./healthspan";

const asOf = "2026-10-02";
const today = isoEpochDay(asOf)!;
const iso = (epochDay: number) => new Date(epochDay * 86_400_000).toISOString().slice(0, 10);
const profile: HealthspanProfile = { age: 35, sex: "male", heightCm: 180 };
const weightKg = 76.5;
const ref = referenceProfile(35, "male", weightKg);
const G = healthspanConfig.gompertzRate;
const W = healthspanConfig.coreWeights;

/** A day exactly at the reference profile (neutral on all terms). */
const refDay = (): Omit<HealthspanDay, "day"> => ({
  sleepHours: 7.5,
  sleepMidpointMin: 210, // 03:30 constant
  azm: 115 / 7,
  steps: 8000,
  strengthMin: 40 / 7,
  vo2maxRun: expectedVo2max(35, "male", weightKg),
  restingHr: 60,
  weightKg,
  bodyFatPct: 20, // FFMI = 76.5*0.8/3.24 = 18.888...
  systolicBp: 115,
  diastolicBp: 75,
});

const series = (n: number, f: (daysAgo: number) => Partial<HealthspanDay> = () => ({})): HealthspanDay[] =>
  Array.from({ length: n }, (_, i) => ({ day: iso(today - (n - 1 - i)), ...refDay(), ...f(n - 1 - i) }));

const run = (days: HealthspanDay[], p: HealthspanProfile = profile) => healthspan(days, p, asOf)!;

describe("Pulse Age v2 (Google CHA + BP + Strength fix)", () => {
  it("neutral reference profile scores Pulse Age = chronological age and Pace = 1.0", () => {
    const r = run(series(180));
    expect(r.pulseAge).toBeCloseTo(35, 1);
    expect(r.paceOfAging).toBeCloseTo(1, 5);
  });

  it("applies exact WEAR-ME weights and G = 0.1 without 9/n renormalization", () => {
    const rWithLean = run(series(180, () => ({ restingHr: 70 })));
    const rNoLean = run(series(180, () => ({ restingHr: 70 })), { ...profile, heightCm: null });
    const expectedRhrYears = (W.restingHr * Math.log(1.08)) / G;
    expect(rWithLean.contributions.find((c) => c.key === "restingHr")!.years).toBeCloseTo(expectedRhrYears, 6);
    expect(rNoLean.contributions.find((c) => c.key === "restingHr")!.years).toBeCloseTo(expectedRhrYears, 6);
    expect(rNoLean.contributions.map((c) => c.key)).not.toContain("leanMass");
  });

  it("scores the 4 core wearable curves faithfully to arXiv:2611.08568v1", () => {
    expect(restingHrLnHr(58)).toBe(0);
    expect(restingHrLnHr(70)).toBeCloseTo(Math.log(1.08), 8);
    expect(restingHrLnHr(90)).toBeCloseTo(Math.log(1.33), 8);

    expect(stepsLnHr(8000)).toBe(0);
    expect(stepsLnHr(9000)).toBeCloseTo(Math.log(0.88), 8);
    expect(stepsLnHr(15000)).toBeCloseTo(Math.log(0.88), 8);

    expect(sleepHoursLnHr(6.0)).toBe(0);
    expect(sleepHoursLnHr(7.5)).toBe(0);
    expect(sleepHoursLnHr(9.0)).toBe(0);
    expect(sleepHoursLnHr(5.0)).toBeCloseTo(Math.log(1.2), 8);
    expect(sleepHoursLnHr(10.0)).toBeCloseTo(Math.log(1.34), 8);

    expect(azmLnHr(100)).toBe(0);
    expect(azmLnHr(245)).toBeCloseTo(Math.log(0.76), 8);
    expect(azmLnHr(418)).toBeCloseTo(Math.log(0.71), 8);
    expect(azmLnHr(500)).toBeCloseTo(Math.log(0.68), 8);
    expect(azmLnHr(1000)).toBeCloseTo(Math.log(0.68), 8);
  });

  it("hits the paper's structural rejuvenation cap (~−3.29 years) on the 4 core wearable metrics", () => {
    const coreOnly = series(180, () => ({
      sleepHours: 7.5,
      restingHr: 55,
      steps: 12000,
      azm: 500 / 7,
      sleepMidpointMin: null,
      strengthMin: null,
      vo2maxRun: null,
      vo2maxDaily: null,
      weightKg: null,
      bodyFatPct: null,
      systolicBp: null,
      diastolicBp: null,
    }));
    const r = run(coreOnly);
    expect(r.deltaYears).toBeCloseTo(-3.292, 2);
  });

  it("flattens Strength above 40 min/week (no J-shape penalty)", () => {
    expect(strengthLnHr(0)).toBeCloseTo(Math.log(1 / 0.83), 8);
    expect(strengthLnHr(40)).toBeCloseTo(0, 8);
    expect(strengthLnHr(120)).toBeCloseTo(0, 8);
    expect(strengthLnHr(240)).toBeCloseTo(0, 8);
  });

  it("handles circular sleep midpoint SD across midnight", () => {
    expect(circularMidpointSd([1430, 10, 1435, 5, 1430, 10, 0])).toBeLessThan(12);
    expect(circularMidpointSd([200, 200, 200])).toBeNull(); // < 5 nights
    expect(sleepRegularityLnHr(25)).toBe(0);
    expect(sleepRegularityLnHr(60)).toBeCloseTo(Math.log(1.16), 8);
    expect(sleepRegularityLnHr(90)).toBeCloseTo(Math.log(1.52), 8);
    expect(sleepRegularityLnHr(120)).toBeCloseTo(Math.log(2.11), 8);
    expect(sleepRegularityLnHr(180)).toBeCloseTo(Math.log(2.11), 8);
  });

  it("integrates all-cause Blood Pressure (Bundy 2017 / Ettehad 2016 / Luo 2020) against 120/80 mmHg", () => {
    expect(bloodPressureLnHr(115, 75)).toBe(0);
    expect(bloodPressureLnHr(120, 80)).toBe(0);
    expect(bloodPressureLnHr(130, 75)).toBeCloseTo(Math.log(1.06), 8);
    expect(bloodPressureLnHr(140, 80)).toBeCloseTo(Math.log(1.18), 8);
    expect(bloodPressureLnHr(120, 90)).toBeCloseTo(Math.log(1.18), 8);
    expect(bloodPressureLnHr(160, 80)).toBeCloseTo(Math.log(1.46), 8);
    const r = run(series(180, () => ({ systolicBp: 140, diastolicBp: 80 })));
    const bp = r.contributions.find((c) => c.key === "bloodPressure")!;
    expect(bp.years).toBeCloseTo(Math.log(1.18) / G, 5);
  });

  it("uses rolling 7-day circular midpoint SD and filters daytime outliers", () => {
    // Seasonal drift (3h shift at day 90) would inflate pooled 180d SD, but rolling 7d stays near 0.
    const drifted = series(180, (ago) => ({
      sleepMidpointMin: ago === 100 ? 927 : ago < 90 ? 210 : 390,
    }));
    const r = run(drifted);
    const reg = r.contributions.find((c) => c.key === "sleepRegularity")!;
    expect(reg.value).toBeLessThan(15);
    expect(reg.recent!).toBeCloseTo(0, 5);
    expect(r.paceOfAging).toBeCloseTo(1, 2);
  });

  it("includes CKM biomarkers when present in the last 365 days", () => {
    const days = series(180, (ago) => (ago === 120 ? { cholHdl: 4.5, egfr: 80, homaIr: 3.0 } : {}));
    const r = run(days);
    expect(r.contributions.find((c) => c.key === "cholHdl")!.years).toBeCloseTo(Math.log(1.46) / G, 5);
    expect(r.contributions.find((c) => c.key === "egfr")!.years).toBeCloseTo(Math.log(1.09) / G, 5);
    expect(r.contributions.find((c) => c.key === "homaIr")!.years).toBeCloseTo(Math.log(1.18) / G, 5);
  });

  it("respects VO2max run vs daily rule and continuous FRIEND expectation", () => {
    const exp = expectedVo2max(35, "male", weightKg);
    const rRun = run(series(180, (ago) => ({ vo2maxRun: ago === 50 ? exp + 7 : null, vo2maxDaily: exp })));
    expect(rRun.vo2maxSource).toBe("run");
    expect(rRun.contributions.find((c) => c.key === "vo2max")!.years).toBeCloseTo((2 * Math.log(0.88)) / G, 5);

    const rDaily = run(series(180, () => ({ vo2maxRun: null, vo2maxDaily: exp + 7 })));
    expect(rDaily.vo2maxSource).toBe("daily");
    expect(rDaily.contributions.find((c) => c.key === "vo2max")!.years).toBeCloseTo((Math.log(0.88)) / G, 5);
  });

  it("requires at least 3 core domains and flags provisional below 20 days", () => {
    expect(healthspan([{ day: asOf, restingHr: 60, steps: 8000 }], profile, asOf)).toBeNull();
    expect(run(series(19)).provisional).toBe(true);
    expect(run(series(20)).provisional).toBe(false);
    expect(ref.steps).toBe(8000);
  });

  it("clamps Pulse Age delta to ±15 years and floors Pulse Age at 18", () => {
    const bad = run(
      series(180, () => ({
        vo2maxRun: 15,
        restingHr: 105,
        steps: 1500,
        sleepHours: 4,
        azm: 0,
        strengthMin: 0,
        systolicBp: 170,
      })),
    );
    expect(bad.deltaYears).toBe(15);
    expect(bad.pulseAge).toBe(50);
    const young = run(series(180, () => ({ vo2maxRun: 75, steps: 12000, azm: 100 })), { age: 20, sex: "male", heightCm: 180 });
    expect(young.pulseAge).toBe(18);
  });

  it("computes Pace of Aging comparing 30d vs 180d", () => {
    const better = run(series(180, (ago) => ({ restingHr: ago < 30 ? 60 : 75 })));
    expect(better.paceOfAging).toBeLessThan(1);
    const worse = run(series(180, (ago) => ({ restingHr: ago < 30 ? 80 : 60 })));
    expect(worse.paceOfAging).toBeGreaterThan(1);
  });

  it("simulates 12-week counterfactual What-If pathways", () => {
    const days = series(180, () => ({
      steps: 5500,
      azm: 100 / 7,
      sleepHours: 6.2,
      restingHr: 68,
      systolicBp: 130,
      strengthMin: 0,
    }));
    const sim = simulateHealthAge(days, profile, asOf, { steps: 9000, azm: 300 });
    expect(sim).not.toBeNull();
    expect(sim!.projectedPulseAge).toBeLessThan(sim!.currentPulseAge);
    expect(sim!.pathways).toHaveLength(3);
    expect(sim!.pathways.map((p) => p.id)).toEqual(["gentle", "balanced", "ambitious"]);
    expect(sim!.pathways[2].projectedPulseAge).toBeLessThanOrEqual(sim!.pathways[0].projectedPulseAge);
  });
});
