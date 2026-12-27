// CKM (Cardiovascular-Kidney-Metabolic) Health Age & organ deviance profiling.
// Source: Esmaeilpour et al. 2026 (arXiv:2603.27787v4), Tables 3-4 & Gast et al. 2012.
// Pure module: no DB or @/lib imports.

export const CKM_THRESHOLDS = {
  cholHdl: 3.5,
  egfr: 90,
  homaIr: 2.0,
} as const;

export const CKM_DEVIANCE_SD = {
  cholHdl: 0.97, // (4.47 - 3.5) = 0.97 aligns -1.0 deviance with paper's TC/HDL = 4.47
  egfr: 16.95, // (90 - 73.05) = 16.95 aligns -1.0 deviance with paper's eGFR = 73.05
  homaIr: 2.68, // (4.68 - 2.0) = 2.68 aligns -1.0 deviance with paper's HOMA-IR = 4.68
} as const;

export const CKM_GOMPERTZ_RATE = 0.1;

export type CkmOrganKey = "cardiovascular" | "kidney" | "metabolic";
export type CkmStatus = "optimal" | "borderline" | "impaired" | "no_data";

export interface CkmLabInput {
  day?: string | null;
  cholHdlRatio?: number | null;
  egfr?: number | null;
  homaIr?: number | null;
}

export interface CkmOrganEvaluation {
  organ: CkmOrganKey;
  biomarker: "cholHdl" | "egfr" | "homaIr";
  label: string;
  unit: string;
  value: number | null;
  threshold: number;
  deviance: number | null;
  hr: number | null;
  yearsDelta: number | null;
  status: CkmStatus;
}

export interface CkmProfile {
  day: string | null;
  organs: CkmOrganEvaluation[];
  ckmDeltaYears: number | null;
  measuredCount: number;
  impairedOrgans: CkmOrganKey[];
  borderlineOrgans: CkmOrganKey[];
  phenotype: string;
}

/** Total Cholesterol / HDL-C ratio HR (arXiv:2603.27787v4, Table 3). */
export function cholHdlHr(ratio: number): number {
  if (ratio < 3.5) return 1.0;
  if (ratio < 4.0) return 1.14;
  if (ratio <= 5.0) return 1.46;
  return 1.86;
}

/** eGFR (mL/min/1.73m²) HR (arXiv:2603.27787v4, Table 4). */
export function egfrHr(val: number): number {
  if (val > 90) return 1.0;
  if (val >= 75) return 1.09;
  if (val >= 60) return 1.1;
  if (val >= 30) return 1.31;
  return 2.2;
}

/** HOMA-IR HR (arXiv:2603.27787v4 / Gast et al. 2012): +18% per unit from 2.0, plateau 1.64 at >= 5.0. */
export function homaIrHr(val: number): number {
  if (val <= 2.0) return 1.0;
  if (val >= 5.0) return 1.64;
  return Math.min(1.64, 1.18 ** (val - 2.0));
}

function statusOf(deviance: number | null): CkmStatus {
  if (deviance == null || !Number.isFinite(deviance)) return "no_data";
  if (deviance >= 0) return "optimal";
  if (deviance > -1) return "borderline";
  return "impaired";
}

function evaluateOrgan(
  organ: CkmOrganKey,
  biomarker: "cholHdl" | "egfr" | "homaIr",
  label: string,
  unit: string,
  value: number | null | undefined,
  threshold: number,
  devianceFn: (v: number) => number,
  hrFn: (v: number) => number,
): CkmOrganEvaluation {
  if (value == null || !Number.isFinite(value)) {
    return { organ, biomarker, label, unit, value: null, threshold, deviance: null, hr: null, yearsDelta: null, status: "no_data" };
  }
  const deviance = devianceFn(value);
  const hr = hrFn(value);
  const yearsDelta = Math.log(hr) / CKM_GOMPERTZ_RATE;
  return {
    organ,
    biomarker,
    label,
    unit,
    value,
    threshold,
    deviance,
    hr,
    yearsDelta,
    status: statusOf(deviance),
  };
}

const ORGAN_NAME: Record<CkmOrganKey, string> = {
  cardiovascular: "Cardiovascular",
  kidney: "Kidney",
  metabolic: "Metabolic",
};

/** Evaluates multi-organ CKM deviance, HRs, and combined age delta from routine blood biomarkers. */
export function evaluateCkmProfile(labs: CkmLabInput | null): CkmProfile {
  const organs: CkmOrganEvaluation[] = [
    evaluateOrgan(
      "cardiovascular",
      "cholHdl",
      "Chol / HDL ratio",
      "ratio",
      labs?.cholHdlRatio,
      CKM_THRESHOLDS.cholHdl,
      (v) => (CKM_THRESHOLDS.cholHdl - v) / CKM_DEVIANCE_SD.cholHdl,
      cholHdlHr,
    ),
    evaluateOrgan(
      "kidney",
      "egfr",
      "eGFR",
      "mL/min/1.73m²",
      labs?.egfr,
      CKM_THRESHOLDS.egfr,
      (v) => (v - CKM_THRESHOLDS.egfr) / CKM_DEVIANCE_SD.egfr,
      egfrHr,
    ),
    evaluateOrgan(
      "metabolic",
      "homaIr",
      "HOMA-IR",
      "index",
      labs?.homaIr,
      CKM_THRESHOLDS.homaIr,
      (v) => (CKM_THRESHOLDS.homaIr - v) / CKM_DEVIANCE_SD.homaIr,
      homaIrHr,
    ),
  ];

  const measured = organs.filter((o) => o.yearsDelta != null);
  const impairedOrgans = organs.filter((o) => o.status === "impaired").map((o) => o.organ);
  const borderlineOrgans = organs.filter((o) => o.status === "borderline").map((o) => o.organ);
  const ckmDeltaYears = measured.length ? measured.reduce((a, o) => a + (o.yearsDelta ?? 0), 0) : null;

  let phenotype = "No labs logged";
  if (measured.length > 0) {
    if (impairedOrgans.length > 0) {
      phenotype = `${impairedOrgans.map((o) => ORGAN_NAME[o]).join(" + ")} impairment`;
    } else if (borderlineOrgans.length > 0) {
      phenotype = `Borderline ${borderlineOrgans.map((o) => ORGAN_NAME[o].toLowerCase()).join(" + ")} strain`;
    } else {
      phenotype = "Optimal across measured organs";
    }
  }

  return {
    day: labs?.day ?? null,
    organs,
    ckmDeltaYears,
    measuredCount: measured.length,
    impairedOrgans,
    borderlineOrgans,
    phenotype,
  };
}

/** Auto-derives Chol/HDL ratio and HOMA-IR from component lab values when not provided directly. */
export function computeDerivedLabs(data: {
  cholHdlRatio?: number | null;
  totalCholMgDl?: number | null;
  hdlMgDl?: number | null;
  homaIr?: number | null;
  fastingGlucoseMgDl?: number | null;
  fastingInsulinUiuMl?: number | null;
}) {
  const cholHdlRatio =
    data.cholHdlRatio != null
      ? data.cholHdlRatio
      : data.totalCholMgDl != null && data.hdlMgDl != null && data.hdlMgDl > 0
        ? Math.round((data.totalCholMgDl / data.hdlMgDl) * 100) / 100
        : null;
  const homaIr =
    data.homaIr != null
      ? data.homaIr
      : data.fastingGlucoseMgDl != null && data.fastingInsulinUiuMl != null
        ? Math.round(((data.fastingGlucoseMgDl * data.fastingInsulinUiuMl) / 405) * 100) / 100
        : null;
  return { cholHdlRatio, homaIr };
}
