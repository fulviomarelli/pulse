// Pulse Age v2: Google Coachable Health Age (arXiv:2611.08568v1) + Blood Pressure (Lewington 2002)
// + Strength J-shape fix (Momma 2022 flattened above 40 min/wk) + CKM biomarkers (arXiv:2603.27787v4).
// Pure module: no DB or @/lib imports.
import { isoEpochDay } from "../scoring/baselines";
import { cholHdlHr, egfrHr, homaIrHr } from "./ckm";
import { piecewiseLinear, referenceVo2max, type Knots, type Sex } from "./fitnessLevel";

/** Google exercise types that count as strength minutes (pipeline) and the strength icon (queries). */
export const STRENGTH_TYPES = /STRENGTH|WEIGHT|CROSSFIT|CALISTHENICS/;

export interface HealthspanDay {
  /** yyyy-MM-dd */
  day: string;
  /** Main-sleep asleep hours. */
  sleepHours?: number | null;
  /** Minutes from local midnight (0..1440) of main sleep midpoint, for circular SD regularity. */
  sleepMidpointMin?: number | null;
  /** Trailing 7-day SRI on [−100, 100] (retained for backward compatibility). */
  sri?: number | null;
  /** Daily Active Zone Minutes (Google AZM, or fallback Z1–3 + 2×Z4–5). */
  azm?: number | null;
  /** Minutes in %HRmax zones 1–3 that day (fallback when `azm` is absent). */
  zone13Min?: number | null;
  /** Minutes in %HRmax zones 4–5 that day (fallback when `azm` is absent). */
  zone45Min?: number | null;
  /** Strength-workout minutes; 0 on a worn day without one. */
  strengthMin?: number | null;
  steps?: number | null;
  /** `run-vo2-max`, mL/kg/min. */
  vo2maxRun?: number | null;
  /** `daily-vo2-max`, mL/kg/min. */
  vo2maxDaily?: number | null;
  /** Google's daily resting HR, bpm. */
  restingHr?: number | null;
  weightKg?: number | null;
  /** Body fat, 0–100 %. */
  bodyFatPct?: number | null;
  /** Daily mean systolic BP, mmHg. */
  systolicBp?: number | null;
  /** Daily mean diastolic BP, mmHg. */
  diastolicBp?: number | null;
  /** Latest CKM lab biomarkers (optional). */
  cholHdl?: number | null;
  egfr?: number | null;
  homaIr?: number | null;
}

export interface HealthspanProfile {
  /** Chronological age in years on the evaluation day (fractional is fine). */
  age: number;
  sex: Sex;
  /** Needed for the lean-mass term (fat-free mass index); the term drops without it. */
  heightCm?: number | null;
}

export type HealthspanCoreInput = "sleepHours" | "restingHr" | "azm" | "steps";
export type HealthspanOptionalInput = "sleepRegularity" | "strength" | "vo2max" | "leanMass" | "bloodPressure" | "cholHdl" | "egfr" | "homaIr";
export type HealthspanInput = HealthspanCoreInput | HealthspanOptionalInput;

const CORE_KEYS: readonly HealthspanCoreInput[] = ["sleepHours", "restingHr", "azm", "steps"];
const ALL_KEYS: readonly HealthspanInput[] = [
  "sleepHours",
  "sleepRegularity",
  "azm",
  "steps",
  "strength",
  "vo2max",
  "restingHr",
  "leanMass",
  "bloodPressure",
  "cholHdl",
  "egfr",
  "homaIr",
];

/** [x, HR] rows → [x, ln HR] knots. */
const lnHr = (rows: [number, number][]): Knots => rows.map(([x, hr]) => [x, Math.log(hr)] as const);

export const curves = {
  // Momma 2022 flattened above 40 min/wk: nadir RR 0.83 at 40 min/wk, no penalty past 40 min/wk.
  strength: lnHr([[0, 1], [40, 0.83], [140, 0.83]]),
  // Fat-free mass index, kg/m². Sedlmeier 2021 AJCN: FFMI 21.9 vs 16.1 → HR 0.70.
  leanMass: lnHr([[16.1, 1], [21.9, 0.7]]),
  // All-cause mortality BP curves anchored at 120/80 mmHg (Bundy 2017 JAMA Cardiol / Ettehad 2016 Lancet / Luo 2020 BMJ).
  sbp: lnHr([[120, 1.0], [130, 1.06], [140, 1.18], [160, 1.46], [180, 1.85]]),
  dbp: lnHr([[80, 1.0], [85, 1.06], [90, 1.18], [100, 1.46], [110, 1.85]]),
} satisfies Record<string, Knots>;

export const healthspanConfig = {
  /** Gompertz aging rate G (arXiv:2611.08568v1: 0.1 ≈ 10% risk increase per year). */
  gompertzRate: 0.1,
  /** Empirical WEAR-ME multicollinearity weights w = R⁻¹1 for the 4 core wearable domains. */
  coreWeights: {
    sleepHours: 0.879,
    restingHr: 0.7066,
    azm: 0.695,
    steps: 0.4773,
  } satisfies Record<HealthspanCoreInput, number>,
  /** Optional domains take weight 1.0 when present, 0 when absent (no 9/n renormalization). */
  optionalWeight: 1.0,
  /** `daily-vo2-max` weight when no `run-vo2-max` is recent (leans on resting HR). */
  dailyVo2maxWeight: 0.5,
  /** Pulse Age delta clamped to ±clampYears, final Pulse Age floored at minAge. */
  clampYears: 15,
  minAge: 18,
  /** S in Pace = 1 + (Δ30d − Δ6mo) / S. */
  paceScaleYears: 5,
  paceMin: -1,
  paceMax: 3,
  runVo2maxLookbackDays: 90,
  labLookbackDays: 365,
  ageWindowDays: 180,
  paceWindowDays: 30,
  /** Fewer days with any input → provisional. */
  minDays: 20,
  /** Fewer core domains (out of 4) → null. */
  minCoreTerms: 3,
  /** Minimum nights inside a 7-day rolling window to compute circular SD of sleep midpoint. */
  minMidpointNights: 5,
  /** Reference targets per factor (used for display and comparisons). */
  reference: {
    restingHr: 60,
    steps: 8_000,
    sleepHours: 7.5,
    sleepRegularity: 30,
    azm: 115,
    strength: 40,
    leanMass: { male: 18.9, female: 15.4 },
    bloodPressure: 120,
    cholHdl: 3.5,
    egfr: 90,
    homaIr: 2.0,
  },
};

/** Expected VO2max (mL/kg/min): continuous FRIEND equation (Mandsager 2018) when weight is known. */
export function expectedVo2max(age: number, sex: Sex, weightKg?: number | null): number {
  if (weightKg != null && Number.isFinite(weightKg) && weightKg > 0) {
    const weightLb = weightKg * 2.2046226218;
    return Math.max(15, 79.9 - 0.39 * age - 13.7 * (sex === "female" ? 1 : 0) - 0.127 * weightLb);
  }
  return referenceVo2max(age, sex);
}

/** Reference profile map for display and tests. */
export function referenceProfile(age: number, sex: Sex, weightKg?: number | null): Record<HealthspanInput, number> {
  const r = healthspanConfig.reference;
  return {
    sleepHours: r.sleepHours,
    sleepRegularity: r.sleepRegularity,
    azm: r.azm,
    steps: r.steps,
    strength: r.strength,
    vo2max: expectedVo2max(age, sex, weightKg),
    restingHr: r.restingHr,
    leanMass: r.leanMass[sex],
    bloodPressure: r.bloodPressure,
    cholHdl: r.cholHdl,
    egfr: r.egfr,
    homaIr: r.homaIr,
  };
}

// ── Individual domain ln(HR) curves ──────────────────────────────────────────

/** Zhang 2016 (arXiv:2611.08568v1 Eq. 3): flat ≤60 bpm, 1.08 at 70, 1.33 at 90 (capped at 110). */
export function restingHrLnHr(rhr: number): number {
  if (rhr <= 60) return 0;
  if (rhr <= 70) return ((rhr - 60) / 10) * Math.log(1.08);
  const x = Math.min(rhr, 110);
  return Math.log(1.08) + ((x - 70) / 20) * (Math.log(1.33) - Math.log(1.08));
}

/** Master 2022 (arXiv:2611.08568v1 Eq. 4): ref 8,000, cap 9,000, HR 0.88 per 1,000 steps. */
export function stepsLnHr(steps: number): number {
  const eff = Math.min(Math.max(0, steps), 9000);
  return ((eff - 8000) / 1000) * Math.log(0.88) || 0;
}

/** Daghlas 2019 (arXiv:2611.08568v1 Eq. 5): optimal 6.0–9.0 h, <6h HR 1.20/h, >9h HR 1.34/h. */
export function sleepHoursLnHr(hours: number): number {
  if (hours < 6.0) return (6.0 - hours) * Math.log(1.2);
  if (hours > 9.0) return (hours - 9.0) * Math.log(1.34);
  return 0;
}

/** Kany 2024 / Wei 2026 (arXiv:2611.08568v1 Eq. 6): weekly AZM quartiles, cap ≥500 min/wk. */
export function azmLnHr(weeklyAzm: number): number {
  if (weeklyAzm < 115) return 0;
  if (weeklyAzm < 245) return ((weeklyAzm - 115) / 130) * Math.log(0.76);
  if (weeklyAzm < 418) return Math.log(0.76) + ((weeklyAzm - 245) / 173) * (Math.log(0.71) - Math.log(0.76));
  if (weeklyAzm < 500) return Math.log(0.71) + ((weeklyAzm - 418) / 82) * (Math.log(0.68) - Math.log(0.71));
  return Math.log(0.68);
}

/** Huang 2020 (arXiv:2611.08568v1 Eq. 12): SD of sleep midpoint (min), ref ≤30, cap 120. */
export function sleepRegularityLnHr(sdMin: number): number {
  const eff = Math.min(Math.max(0, sdMin), 120);
  if (eff <= 30) return 0;
  if (eff <= 60) return ((eff - 30) / 30) * Math.log(1.16);
  if (eff <= 90) return Math.log(1.16) + ((eff - 60) / 30) * (Math.log(1.52) - Math.log(1.16));
  return Math.log(1.52) + ((eff - 90) / 30) * (Math.log(2.11) - Math.log(1.52));
}

/** Mandsager 2018 (arXiv:2611.08568v1 Eq. 11): HR 0.88 per 1 MET (3.5 mL/kg/min) above expected. */
export function vo2maxLnHr(vo2: number, expected: number): number {
  return ((vo2 - expected) / 3.5) * Math.log(0.88);
}

/** Momma 2022 flattened above 40 min/wk: 0 min carries +ln(1/0.83), ≥40 min is 0. */
export function strengthLnHr(weeklyMin: number): number {
  return piecewiseLinear(curves.strength, weeklyMin) - piecewiseLinear(curves.strength, healthspanConfig.reference.strength);
}

/** Sedlmeier 2021: FFMI vs sex-specific median. */
export function leanMassLnHr(ffmi: number, sex: Sex): number {
  return piecewiseLinear(curves.leanMass, ffmi) - piecewiseLinear(curves.leanMass, healthspanConfig.reference.leanMass[sex]);
}

/** All-cause mortality BP risk anchored at 120/80 mmHg (Bundy 2017 / Ettehad 2016 / Luo 2020). */
export function bloodPressureLnHr(systolic: number, diastolic?: number | null): number {
  const sbpPart = piecewiseLinear(curves.sbp, systolic);
  const dbpPart = diastolic != null && Number.isFinite(diastolic) ? piecewiseLinear(curves.dbp, diastolic) : 0;
  return Math.max(0, sbpPart, dbpPart);
}

/** Circular standard deviation (in minutes) of clock midpoints on a 24-hour circle (0..1440). */
export function circularMidpointSd(midpointsMin: number[], minNights = healthspanConfig.minMidpointNights): number | null {
  const valid = midpointsMin.filter((x) => Number.isFinite(x));
  if (valid.length < minNights) return null;
  const twoPi = Math.PI * 2;
  let sinSum = 0;
  let cosSum = 0;
  for (const m of valid) {
    const theta = (((m % 1440) + 1440) % 1440) / 1440 * twoPi;
    sinSum += Math.sin(theta);
    cosSum += Math.cos(theta);
  }
  const meanTheta = Math.atan2(sinSum, cosSum);
  let sq = 0;
  for (const m of valid) {
    const theta = (((m % 1440) + 1440) % 1440) / 1440 * twoPi;
    let diff = theta - meanTheta;
    while (diff > Math.PI) diff -= twoPi;
    while (diff < -Math.PI) diff += twoPi;
    const diffMin = (diff / twoPi) * 1440;
    sq += diffMin * diffMin;
  }
  return Math.sqrt(sq / valid.length);
}

/**
 * Mean of rolling 7-day circular SDs of nocturnal sleep midpoints (Huang 2020 JACC).
 * Excludes daytime mis-tagged sessions (midpoint strictly between 11:00 and 21:00).
 * Using 7-day rolling windows ensures 180d and 30d share the exact same scale.
 */
export function rolling7dMidpointSd(days: HealthspanDay[]): number | null {
  const pts = days
    .map((d) => ({ epoch: isoEpochDay(d.day), m: d.sleepMidpointMin }))
    .filter((p): p is { epoch: number; m: number } => {
      if (p.epoch == null || p.m == null || !Number.isFinite(p.m)) return false;
      const norm = ((p.m % 1440) + 1440) % 1440;
      return norm <= 660 || norm >= 1260;
    })
    .sort((a, b) => a.epoch - b.epoch);
  if (pts.length < healthspanConfig.minMidpointNights) return null;

  const sds: number[] = [];
  let start = 0;
  for (let end = 0; end < pts.length; end++) {
    while (pts[end].epoch - pts[start].epoch > 6) start++;
    const win = pts.slice(start, end + 1).map((p) => p.m);
    const sd = circularMidpointSd(win, healthspanConfig.minMidpointNights);
    if (sd != null) sds.push(sd);
  }
  return sds.length ? sds.reduce((a, b) => a + b, 0) / sds.length : null;
}

// ── Types & Summary ──────────────────────────────────────────────────────────

export interface HealthspanContribution {
  key: HealthspanInput;
  /** The window's value in the domain's units. */
  value: number;
  /** Same input over the last 30 days (Pace window). */
  recent?: number;
  reference: number;
  /** Weight applied (empirical WEAR-ME weight for core, 1.0 or 0.5 for optional). */
  weight: number;
  /** Signed years added to Pulse Age: (weight × lnHR) / G. */
  years: number;
}

export interface HealthspanResult {
  pulseAge: number;
  /** Pulse Age − age (clamped to ±clampYears, or floored so pulseAge ≥ 18). */
  deltaYears: number;
  paceOfAging: number;
  contributions: HealthspanContribution[];
  vo2maxSource: "run" | "daily" | null;
  dataDays: number;
  provisional: boolean;
  paceProvisional: boolean;
  /** Extra metadata useful for UI display (e.g. mean diastolic BP, mean weight kg). */
  meta?: {
    diastolicBp?: number | null;
    weightKg?: number | null;
  };
}

export type HealthspanSummary = Partial<Record<HealthspanInput, number>> & {
  diastolicBp?: number | null;
  weightKg?: number | null;
};

const mean = (xs: (number | null | undefined)[]): number | undefined => {
  const v = xs.filter((x): x is number => x != null && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : undefined;
};

const latest = (days: HealthspanDay[], pick: (d: HealthspanDay) => number | null | undefined): number | undefined => {
  for (let i = days.length - 1; i >= 0; i--) {
    const v = pick(days[i]);
    if (v != null && Number.isFinite(v)) return v;
  }
  return undefined;
};

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

const hasInput = (d: HealthspanDay) => Object.entries(d).some(([k, v]) => k !== "day" && v != null);

function dayAzm(d: HealthspanDay): number | null {
  if (d.azm != null && Number.isFinite(d.azm)) return d.azm;
  if (d.zone13Min != null || d.zone45Min != null) {
    return (d.zone13Min ?? 0) + 2 * (d.zone45Min ?? 0);
  }
  return null;
}

function summarize(days: HealthspanDay[], heightCm: number | null | undefined, run: boolean, labDays: HealthspanDay[]): HealthspanSummary {
  const week = (xs: (number | null | undefined)[]) => {
    const m = mean(xs);
    return m == null ? undefined : m * 7;
  };
  const h2 = heightCm ? (heightCm / 100) ** 2 : null;
  const midpointSd = rolling7dMidpointSd(days);
  const weightKg = mean(days.map((d) => d.weightKg));
  const diastolicBp = mean(days.map((d) => d.diastolicBp));

  const raw: Partial<Record<HealthspanInput, number | undefined>> = {
    sleepHours: mean(days.map((d) => d.sleepHours)),
    sleepRegularity: midpointSd ?? undefined,
    azm: week(days.map(dayAzm)),
    steps: mean(days.map((d) => d.steps)),
    strength: week(days.map((d) => d.strengthMin)),
    vo2max: mean(days.map((d) => (run ? d.vo2maxRun : d.vo2maxDaily))),
    restingHr: mean(days.map((d) => d.restingHr)),
    leanMass:
      h2 == null
        ? undefined
        : mean(days.map((d) => (d.weightKg != null && d.bodyFatPct != null ? (d.weightKg * (1 - d.bodyFatPct / 100)) / h2 : null))),
    bloodPressure: mean(days.map((d) => d.systolicBp)),
    cholHdl: latest(labDays, (d) => d.cholHdl),
    egfr: latest(labDays, (d) => d.egfr),
    homaIr: latest(labDays, (d) => d.homaIr),
  };

  const out: HealthspanSummary = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v != null && Number.isFinite(v)) out[k as HealthspanInput] = v;
  }
  if (diastolicBp != null && Number.isFinite(diastolicBp)) out.diastolicBp = diastolicBp;
  if (weightKg != null && Number.isFinite(weightKg)) out.weightKg = weightKg;
  return out;
}

/** Pure domain evaluation reused by both server pipeline and client What-If simulator. */
export function evaluateHealthAgeFromSummary(
  s: HealthspanSummary,
  profile: HealthspanProfile,
  vo2Source: "run" | "daily" | null,
): { years: number; pulseAge: number; clampedDelta: number; contributions: HealthspanContribution[] } | null {
  const cfg = healthspanConfig;
  const presentCore = CORE_KEYS.filter((k) => s[k] != null);
  if (presentCore.length < cfg.minCoreTerms) return null;

  const ref = referenceProfile(profile.age, profile.sex, s.weightKg);
  const contributions: HealthspanContribution[] = [];

  for (const key of ALL_KEYS) {
    const value = s[key];
    if (value == null || !Number.isFinite(value)) continue;
    let lnHazard = 0;
    let weight = cfg.optionalWeight;

    switch (key) {
      case "sleepHours":
        lnHazard = sleepHoursLnHr(value);
        weight = cfg.coreWeights.sleepHours;
        break;
      case "restingHr":
        lnHazard = restingHrLnHr(value);
        weight = cfg.coreWeights.restingHr;
        break;
      case "azm":
        lnHazard = azmLnHr(value);
        weight = cfg.coreWeights.azm;
        break;
      case "steps":
        lnHazard = stepsLnHr(value);
        weight = cfg.coreWeights.steps;
        break;
      case "sleepRegularity":
        lnHazard = sleepRegularityLnHr(value);
        break;
      case "strength":
        lnHazard = strengthLnHr(value);
        break;
      case "vo2max":
        lnHazard = vo2maxLnHr(value, ref.vo2max);
        weight = vo2Source === "run" ? cfg.optionalWeight : cfg.dailyVo2maxWeight;
        break;
      case "leanMass":
        lnHazard = leanMassLnHr(value, profile.sex);
        break;
      case "bloodPressure":
        lnHazard = bloodPressureLnHr(value, s.diastolicBp);
        break;
      case "cholHdl":
        lnHazard = Math.log(cholHdlHr(value));
        break;
      case "egfr":
        lnHazard = Math.log(egfrHr(value));
        break;
      case "homaIr":
        lnHazard = Math.log(homaIrHr(value));
        break;
    }

    contributions.push({
      key,
      value,
      reference: ref[key],
      weight,
      years: (weight * lnHazard) / cfg.gompertzRate,
    });
  }

  const years = contributions.reduce((a, c) => a + c.years, 0);
  const clampedDelta = clamp(years, -cfg.clampYears, cfg.clampYears);
  const pulseAge = Math.max(cfg.minAge, profile.age + clampedDelta);
  return { years, pulseAge, clampedDelta: pulseAge - profile.age, contributions };
}

/**
 * Pulse Age v2 over the 6 months to `asOf`, and Pace of Aging from the last 30 days against those 6 months.
 * Null when fewer than `minCoreTerms` (3 of 4) core wearable domains have data.
 */
export function healthspan(days: HealthspanDay[], profile: HealthspanProfile, asOf: string): HealthspanResult | null {
  const cfg = healthspanConfig;
  const today = isoEpochDay(asOf);
  if (today == null) return null;
  const within = (n: number) =>
    days.filter((d) => {
      const e = isoEpochDay(d.day);
      return e != null && e <= today && today - e < n;
    });

  const sixMonths = within(cfg.ageWindowDays);
  const labWindow = within(cfg.labLookbackDays).sort((a, b) => a.day.localeCompare(b.day));
  const run = within(cfg.runVo2maxLookbackDays).some((d) => d.vo2maxRun != null);
  const vo2Source: "run" | "daily" | null = run
    ? "run"
    : sixMonths.some((d) => d.vo2maxDaily != null)
      ? "daily"
      : null;

  const long = summarize(sixMonths, profile.heightCm, run, labWindow);
  const short = { ...long, ...summarize(within(cfg.paceWindowDays), profile.heightCm, run, labWindow) };
  const a = evaluateHealthAgeFromSummary(long, profile, vo2Source);
  const b = evaluateHealthAgeFromSummary(short, profile, vo2Source);
  if (!a || !b) return null;

  const withData = sixMonths.filter(hasInput);
  const allPast = within(Infinity).filter(hasInput);
  const first = allPast.length ? Math.min(...allPast.map((d) => isoEpochDay(d.day)!)) : today;
  return {
    pulseAge: a.pulseAge,
    deltaYears: a.clampedDelta,
    paceOfAging: clamp(1 + (b.years - a.years) / cfg.paceScaleYears, cfg.paceMin, cfg.paceMax),
    contributions: a.contributions.map((c) => ({ ...c, recent: short[c.key] ?? c.value })),
    vo2maxSource: long.vo2max == null ? null : run ? "run" : "daily",
    dataDays: withData.length,
    provisional: withData.length < cfg.minDays,
    paceProvisional: today - first + 1 < cfg.ageWindowDays,
    meta: {
      diastolicBp: long.diastolicBp ?? null,
      weightKg: long.weightKg ?? null,
    },
  };
}

// ── 12-week Counterfactual What-If Simulator (inspired by SensorWM, arXiv:2611.08568v1) ──

export type FeasibilityLevel = "easy" | "moderate" | "ambitious";

export type WhatIfLeverKey = "steps" | "azm" | "sleepHours" | "restingHr" | "bloodPressure" | "vo2max" | "strength";

export interface LeverStats {
  current: number;
  p10: number;
  p50: number;
  p90: number;
  sd: number;
}

export interface WhatIfPathway {
  id: "gentle" | "balanced" | "ambitious";
  label: string;
  description: string;
  overrides: Partial<Record<WhatIfLeverKey, number>>;
  projectedPulseAge: number;
  deltaFromCurrent: number;
  feasibility: FeasibilityLevel;
}

export interface WhatIfSimulation {
  currentPulseAge: number;
  currentDeltaYears: number;
  projectedPulseAge: number;
  deltaFromCurrent: number;
  feasibility: FeasibilityLevel;
  summary: HealthspanSummary;
  profile: HealthspanProfile;
  vo2maxSource: "run" | "daily" | null;
  stats: Partial<Record<WhatIfLeverKey, LeverStats>>;
  pathways: WhatIfPathway[];
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function leverStats(vals: number[], current: number): LeverStats {
  const clean = vals.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (clean.length < 2) return { current, p10: current, p50: current, p90: current, sd: 0 };
  const m = clean.reduce((a, b) => a + b, 0) / clean.length;
  const sd = Math.sqrt(clean.reduce((a, b) => a + (b - m) ** 2, 0) / clean.length);
  return { current, p10: percentile(clean, 0.1), p50: percentile(clean, 0.5), p90: percentile(clean, 0.9), sd };
}

/** Feasibility of a set of overrides relative to the person's historical variability (180d). */
export function assessFeasibility(
  overrides: Partial<Record<WhatIfLeverKey, number>>,
  base: HealthspanSummary,
  stats: Partial<Record<WhatIfLeverKey, LeverStats>>,
): FeasibilityLevel {
  let maxZ = 0;
  const fallbackSd: Record<WhatIfLeverKey, number> = {
    steps: 2000,
    azm: 80,
    sleepHours: 0.7,
    restingHr: 3.0,
    bloodPressure: 6.0,
    vo2max: 2.5,
    strength: 30,
  };
  for (const [k, target] of Object.entries(overrides) as [WhatIfLeverKey, number | undefined][]) {
    if (target == null) continue;
    const cur = base[k];
    if (cur == null) continue;
    const sd = Math.max(stats[k]?.sd ?? 0, fallbackSd[k]);
    const z = Math.abs(target - cur) / sd;
    if (z > maxZ) maxZ = z;
  }
  if (maxZ <= 0.75) return "easy";
  if (maxZ <= 1.5) return "moderate";
  return "ambitious";
}

/**
 * Simulates 12-week counterfactual Pulse Age trajectories with historical feasibility stats
 * and 3 auto-generated pathways (Gentle, Balanced, Ambitious).
 */
export function simulateHealthAge(
  days: HealthspanDay[],
  profile: HealthspanProfile,
  asOf: string,
  overrides: Partial<Record<WhatIfLeverKey, number>> = {},
): WhatIfSimulation | null {
  const today = isoEpochDay(asOf);
  if (today == null) return null;
  const within = (n: number) =>
    days.filter((d) => {
      const e = isoEpochDay(d.day);
      return e != null && e <= today && today - e < n;
    });
  const sixMonths = within(healthspanConfig.ageWindowDays);
  const labWindow = within(healthspanConfig.labLookbackDays).sort((a, b) => a.day.localeCompare(b.day));
  const run = within(healthspanConfig.runVo2maxLookbackDays).some((d) => d.vo2maxRun != null);
  const vo2Source: "run" | "daily" | null = run
    ? "run"
    : sixMonths.some((d) => d.vo2maxDaily != null)
      ? "daily"
      : null;

  const base = summarize(sixMonths, profile.heightCm, run, labWindow);
  const baseEval = evaluateHealthAgeFromSummary(base, profile, vo2Source);
  if (!baseEval) return null;

  const stats: Partial<Record<WhatIfLeverKey, LeverStats>> = {};
  if (base.steps != null) stats.steps = leverStats(sixMonths.map((d) => d.steps ?? NaN), base.steps);
  if (base.azm != null) {
    // Weekly rolling approx by scaling daily AZM × 7
    stats.azm = leverStats(sixMonths.map((d) => { const v = dayAzm(d); return v == null ? NaN : v * 7; }), base.azm);
  }
  if (base.sleepHours != null) stats.sleepHours = leverStats(sixMonths.map((d) => d.sleepHours ?? NaN), base.sleepHours);
  if (base.restingHr != null) stats.restingHr = leverStats(sixMonths.map((d) => d.restingHr ?? NaN), base.restingHr);
  if (base.bloodPressure != null) stats.bloodPressure = leverStats(sixMonths.map((d) => d.systolicBp ?? NaN), base.bloodPressure);
  if (base.vo2max != null) {
    stats.vo2max = leverStats(sixMonths.map((d) => (run ? d.vo2maxRun : d.vo2maxDaily) ?? NaN), base.vo2max);
  }
  if (base.strength != null) {
    stats.strength = leverStats(sixMonths.map((d) => (d.strengthMin == null ? NaN : d.strengthMin * 7)), base.strength);
  }

  const project = (ov: Partial<Record<WhatIfLeverKey, number>>) => {
    const merged: HealthspanSummary = { ...base, ...ov };
    const res = evaluateHealthAgeFromSummary(merged, profile, vo2Source) ?? baseEval;
    return {
      pulseAge: res.pulseAge,
      delta: res.pulseAge - baseEval.pulseAge,
      feasibility: assessFeasibility(ov, base, stats),
    };
  };

  const clampTarget = (v: number, lo: number, hi: number) => Math.round(clamp(v, lo, hi) * 10) / 10;

  const makePathway = (
    id: WhatIfPathway["id"],
    label: string,
    description: string,
    stepDelta: number,
    azmDelta: number,
    sleepTarget: number,
    rhrDelta: number,
    bpDelta: number,
    vo2Delta: number,
    strengthTarget: number,
  ): WhatIfPathway => {
    const ov: Partial<Record<WhatIfLeverKey, number>> = {};
    if (base.steps != null && base.steps < 9000) ov.steps = Math.round(Math.min(9000, base.steps + stepDelta));
    if (base.azm != null && base.azm < 500) ov.azm = Math.round(Math.min(500, base.azm + azmDelta));
    if (base.sleepHours != null && base.sleepHours < sleepTarget) ov.sleepHours = clampTarget(sleepTarget, 6, 9);
    if (base.restingHr != null && base.restingHr > 60) ov.restingHr = Math.max(55, Math.round(base.restingHr - rhrDelta));
    if (base.bloodPressure != null && base.bloodPressure > 120) ov.bloodPressure = Math.max(120, Math.round(base.bloodPressure - bpDelta));
    if (base.vo2max != null) ov.vo2max = clampTarget(base.vo2max + vo2Delta, 20, 75);
    if ((base.strength ?? 0) < strengthTarget) ov.strength = strengthTarget;
    const proj = project(ov);
    return {
      id,
      label,
      description,
      overrides: ov,
      projectedPulseAge: proj.pulseAge,
      deltaFromCurrent: proj.delta,
      feasibility: proj.feasibility,
    };
  };

  const pathways: WhatIfPathway[] = [
    makePathway("gentle", "Gentle", "Small sustainable tweaks over 12 weeks.", 1000, 45, 7.0, 2, 4, 1.0, 40),
    makePathway("balanced", "Balanced", "High-return habits within typical flexibility.", 2000, 120, 7.5, 4, 8, 2.5, 40),
    makePathway("ambitious", "Ambitious", "Max aerobic & metabolic push in 12 weeks.", 3500, 250, 7.8, 6, 12, 4.0, 60),
  ];

  const main = project(overrides);
  return {
    currentPulseAge: baseEval.pulseAge,
    currentDeltaYears: baseEval.clampedDelta,
    projectedPulseAge: main.pulseAge,
    deltaFromCurrent: main.delta,
    feasibility: main.feasibility,
    summary: base,
    profile,
    vo2maxSource: vo2Source,
    stats,
    pathways,
  };
}
