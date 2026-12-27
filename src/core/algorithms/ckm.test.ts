import { describe, expect, it } from "vitest";
import { cholHdlHr, egfrHr, evaluateCkmProfile, homaIrHr } from "./ckm";

describe("CKM hazard ratios (arXiv:2603.27787v4)", () => {
  it("computes TC/HDL step function per Table 3", () => {
    expect(cholHdlHr(3.2)).toBe(1.0);
    expect(cholHdlHr(3.5)).toBe(1.14);
    expect(cholHdlHr(3.99)).toBe(1.14);
    expect(cholHdlHr(4.0)).toBe(1.46);
    expect(cholHdlHr(5.0)).toBe(1.46);
    expect(cholHdlHr(5.1)).toBe(1.86);
  });

  it("computes eGFR step function per Table 4", () => {
    expect(egfrHr(96)).toBe(1.0);
    expect(egfrHr(90)).toBe(1.09);
    expect(egfrHr(75)).toBe(1.09);
    expect(egfrHr(74)).toBe(1.1);
    expect(egfrHr(60)).toBe(1.1);
    expect(egfrHr(59)).toBe(1.31);
    expect(egfrHr(30)).toBe(1.31);
    expect(egfrHr(25)).toBe(2.2);
  });

  it("computes HOMA-IR continuous risk capped at 1.64", () => {
    expect(homaIrHr(1.5)).toBe(1.0);
    expect(homaIrHr(2.0)).toBe(1.0);
    expect(homaIrHr(3.0)).toBeCloseTo(1.18, 6);
    expect(homaIrHr(4.0)).toBeCloseTo(1.18 ** 2, 6);
    expect(homaIrHr(5.0)).toBe(1.64);
    expect(homaIrHr(8.0)).toBe(1.64);
  });

  it("evaluates empty, optimal, borderline, and impaired multi-organ phenotypes", () => {
    expect(evaluateCkmProfile(null).phenotype).toBe("No labs logged");
    expect(evaluateCkmProfile(null).ckmDeltaYears).toBeNull();

    const opt = evaluateCkmProfile({ day: "2026-11-01", cholHdlRatio: 3.0, egfr: 98, homaIr: 1.4 });
    expect(opt.phenotype).toBe("Optimal across measured organs");
    expect(opt.ckmDeltaYears).toBeCloseTo(0, 10);
    expect(opt.measuredCount).toBe(3);

    const mixed = evaluateCkmProfile({ day: "2026-11-01", cholHdlRatio: 4.5, egfr: 80, homaIr: 1.8 });
    expect(mixed.impairedOrgans).toEqual(["cardiovascular"]);
    expect(mixed.borderlineOrgans).toEqual(["kidney"]);
    expect(mixed.phenotype).toBe("Cardiovascular impairment");
    expect(mixed.ckmDeltaYears!).toBeCloseTo((Math.log(1.46) + Math.log(1.09)) / 0.1, 6);

    const isolatedKidney = evaluateCkmProfile({ egfr: 58 });
    expect(isolatedKidney.impairedOrgans).toEqual(["kidney"]);
    expect(isolatedKidney.measuredCount).toBe(1);
    expect(isolatedKidney.organs.find((o) => o.organ === "kidney")!.deviance!).toBeLessThan(-1);
  });
});
