import { describe, expect, it } from "vitest";
import { activityCost } from "./activityCost";
import { hrvStatus } from "./hrvStatus";
import { computeSleepStress } from "./sleepStress";
import { latestWeightTrend, smoothWeightSeries } from "./smoothedWeight";
import { activityClass, aerobicTE, sessionRecoveryHours, steadyEpoc } from "./trainingEffect";
import { trainingReadiness } from "./trainingReadiness";
import { classifyTrainingStatus } from "./trainingStatus";
import { classifyBloodPressure } from "../scoring/bloodPressure";

describe("pulse-mobile ported algorithms", () => {
  it("classifies blood pressure under ESH 2023 and AHA 2017", () => {
    expect(classifyBloodPressure(118, 76, "esh")).toBe("optimal");
    expect(classifyBloodPressure(125, 82, "esh")).toBe("normal");
    expect(classifyBloodPressure(135, 86, "esh")).toBe("highNormal");
    expect(classifyBloodPressure(145, 85, "esh")).toBe("isolatedSystolic");
    expect(classifyBloodPressure(145, 95, "esh")).toBe("grade1");
    expect(classifyBloodPressure(125, 76, "aha")).toBe("elevated");
    expect(classifyBloodPressure(132, 82, "aha")).toBe("stage1");
    expect(classifyBloodPressure(185, 110, "aha")).toBe("crisis");
  });

  it("computes sleep stress proxy from sleeping HR", () => {
    const hr = [...Array(60).fill(52), ...Array(15).fill(72), ...Array(60).fill(54)];
    const asleep = Array(hr.length).fill(true);
    const res = computeSleepStress(hr, asleep, 50, 190);
    expect(res).not.toBeNull();
    expect(res!.stressedMin).toBe(15);
    expect(res!.pct).toBeGreaterThan(10);
  });

  it("computes HRV status (balanced vs building vs low)", () => {
    expect(hrvStatus([50, 52, 51]).status).toBeNull();
    const base = Array(30).fill(50).map((v, i) => v + (i % 2 === 0 ? -3 : 3));
    expect(hrvStatus([...base, ...Array(7).fill(51)]).status).toBe("balanced");
    expect(hrvStatus([...base, ...Array(7).fill(35)]).status).toBe("low");
  });

  it("computes aerobic TE, recovery hours, readiness, training status and activity cost", () => {
    const epoc = steadyEpoc(0.7, 60);
    expect(epoc).toBeGreaterThan(100);
    const ac = activityClass(48, 30, 22, true, 4);
    const te = aerobicTE(epoc, ac);
    expect(te).toBeGreaterThan(2);
    expect(sessionRecoveryHours(te)).toBeGreaterThan(0);

    const ready = trainingReadiness({
      sleep: 88,
      recoveryHours: 8,
      hrvStatus: { status: "balanced", direction: null },
      loadRatio: 1.0,
      sleepHistory: [80, 82, 85],
      stressHistory: [0.6, 0.7, 0.8],
      hoursAwake: 15,
    });
    expect(ready?.score).toBeGreaterThan(70);

    const st = classifyTrainingStatus({
      acwr: 1.05,
      vo2Points: [
        { day: "2026-10-01", value: 45 },
        { day: "2026-10-15", value: 46 },
        { day: "2026-10-29", value: 47 },
      ],
      hrvLowDays: 0,
      hrvBalanced: true,
    });
    expect(st?.status).toBe("productive");

    const rec = new Map<string, number>();
    for (let i = 1; i <= 30; i++) rec.set(`2026-10-${String(i).padStart(2, "0")}`, 70);
    rec.set("2026-10-02", 55);
    rec.set("2026-10-06", 56);
    rec.set("2026-10-10", 54);
    rec.set("2026-10-14", 55);
    const cost = activityCost(new Map([["RUNNING", new Set(["2026-10-01", "2026-10-05", "2026-10-09", "2026-10-13"])]]), rec);
    expect(cost.items[0].reason).toBeNull();
    if (cost.items[0].reason === null) expect(cost.items[0].change).toBeLessThan(-10);
  });

  it("smooths noisy weight series via EWMA", () => {
    const s = smoothWeightSeries([
      { day: "2026-10-01", value: 75 },
      { day: "2026-10-02", value: 76.5 },
      { day: "2026-10-03", value: 74.8 },
    ], 0.2);
    expect(s).toHaveLength(3);
    expect(latestWeightTrend([{ day: "2026-10-01", value: 75 }, { day: "2026-10-02", value: 76 }], 0.5)).toBe(75.5);
  });
});
