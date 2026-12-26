// Training Readiness (1–100), ported from pulse-mobile.
import type { HrvStatus } from "./hrvStatus";

export const trainingReadinessConfig = {
  weights: { sleep: 0.25, recoveryTime: 0.25, hrv: 0.15, load: 0.15, sleepHistory: 0.1, stressHistory: 0.1 },
  recoveryHorizonHours: 72,
  recoveryPower: 1.3,
  hrv: { balanced: 100, high: 75, low: 55, poor: 25 },
  load: { optimalFrom: 0.8, optimalTo: 1.5, floorAt: 2.0, floor: 30, under: 90 },
  stressFrom: 0.75,
  stressPerPoint: 50,
  capAboveWeakest: 30,
  longDayHours: 18,
  longDayPenalty: 10,
};

export type ReadinessBand = "prime" | "high" | "moderate" | "low" | "poor";
export const readinessBand = (score: number): ReadinessBand =>
  score >= 95 ? "prime" : score >= 75 ? "high" : score >= 50 ? "moderate" : score >= 25 ? "low" : "poor";

export type ReadinessFactorKey = keyof typeof trainingReadinessConfig.weights;

export interface TrainingReadinessInput {
  sleep: number | null;
  recoveryHours: number | null;
  hrvStatus: Pick<Extract<HrvStatus, { status: string }>, "status" | "direction"> | null;
  loadRatio: number | null;
  sleepHistory: (number | null)[];
  stressHistory: (number | null)[];
  hoursAwake: number | null;
}

export const recoveryTimeFactor = (hours: number) => {
  const c = trainingReadinessConfig;
  return 100 * (1 - Math.min(Math.max(hours, 0), c.recoveryHorizonHours) / c.recoveryHorizonHours) ** c.recoveryPower;
};

export function loadFactor(ratio: number): number {
  const l = trainingReadinessConfig.load;
  if (ratio < l.optimalFrom) return l.under;
  if (ratio <= l.optimalTo) return 100;
  if (ratio >= l.floorAt) return l.floor;
  return 100 - ((ratio - l.optimalTo) / (l.floorAt - l.optimalTo)) * (100 - l.floor);
}

const meanOf = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

export function readinessFactors(a: TrainingReadinessInput): Record<ReadinessFactorKey, number | null> {
  const c = trainingReadinessConfig;
  const h = a.hrvStatus;
  const stress = meanOf(a.stressHistory);
  return {
    sleep: a.sleep == null ? null : Math.min(100, Math.max(0, a.sleep)),
    recoveryTime: a.recoveryHours == null ? null : recoveryTimeFactor(a.recoveryHours),
    hrv: !h?.status ? null : h.status === "balanced" ? c.hrv.balanced : h.status === "low" ? c.hrv.poor : h.direction === "high" ? c.hrv.high : c.hrv.low,
    load: a.loadRatio == null ? null : loadFactor(a.loadRatio),
    sleepHistory: meanOf(a.sleepHistory),
    stressHistory: stress == null ? null : Math.max(0, Math.min(100, 100 - c.stressPerPoint * Math.max(0, stress - c.stressFrom))),
  };
}

export type TrainingReadiness = {
  score: number;
  band: ReadinessBand;
  factors: Record<ReadinessFactorKey, number | null>;
  limiting: ReadinessFactorKey | null;
  longDay: boolean;
};

export function trainingReadiness(a: TrainingReadinessInput): TrainingReadiness | null {
  const c = trainingReadinessConfig;
  const factors = readinessFactors(a);
  const present = (Object.keys(c.weights) as ReadinessFactorKey[]).filter((k) => factors[k] != null);
  if (present.length < 3 || (factors.sleep == null && factors.recoveryTime == null)) return null;
  const total = present.reduce((s, k) => s + c.weights[k], 0);
  let score = present.reduce((s, k) => s + c.weights[k] * factors[k]!, 0) / total;
  const weakest = present.reduce((w, k) => (factors[k]! < factors[w]! ? k : w), present[0]);
  score = Math.min(score, factors[weakest]! + c.capAboveWeakest);
  const longDay = a.hoursAwake != null && a.hoursAwake > c.longDayHours;
  if (longDay) score -= c.longDayPenalty;
  score = Math.round(Math.min(100, Math.max(1, score)));
  return { score, band: readinessBand(score), factors, limiting: factors[weakest]! < 75 ? weakest : null, longDay };
}
