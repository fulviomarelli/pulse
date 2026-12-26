// Training Status classification from VO2max trend (28d), acute/chronic load ratio and HRV Status (ported from pulse-mobile).

export const trainingStatusConfig = {
  vo2Days: 28,
  vo2MinPoints: 3,
  vo2MinSpan: 14,
  vo2Change: 1.5, // ml/kg/min per month
  detrainRatio: 0.6,
  optimalLow: 0.8,
  optimalHigh: 1.3,
  overreachRatio: 1.5,
};

export type TrainingStatusKey =
  | "productive"
  | "peaking"
  | "recovery"
  | "maintaining"
  | "unproductive"
  | "strained"
  | "overreaching"
  | "detraining";

export type TrainingStatusResult = {
  status: TrainingStatusKey;
  label: string;
  vo2TrendPerMonth: number | null;
  tone: "optimal" | "warning" | "alert" | "neutral";
};

const META: Record<TrainingStatusKey, { label: string; tone: TrainingStatusResult["tone"] }> = {
  productive: { label: "Productive", tone: "optimal" },
  peaking: { label: "Peaking", tone: "optimal" },
  recovery: { label: "Recovery", tone: "neutral" },
  maintaining: { label: "Maintaining", tone: "neutral" },
  unproductive: { label: "Unproductive", tone: "warning" },
  strained: { label: "Strained", tone: "warning" },
  overreaching: { label: "Overreaching", tone: "alert" },
  detraining: { label: "Detraining", tone: "warning" },
};

/** Ordinary least squares slope in units/month (30 days) for dated VO2max points. */
export function vo2Trend(points: readonly { day: string; value: number }[]): number | null {
  const c = trainingStatusConfig;
  if (points.length < c.vo2MinPoints) return null;
  const sorted = [...points].sort((a, b) => (a.day < b.day ? -1 : 1));
  const t0 = Date.parse(`${sorted[0].day}T00:00:00Z`) / 86_400_000;
  const xs = sorted.map((p) => Date.parse(`${p.day}T00:00:00Z`) / 86_400_000 - t0);
  if (xs[xs.length - 1] < c.vo2MinSpan) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = sorted.reduce((a, p) => a + p.value, 0) / sorted.length;
  const num = xs.reduce((s, x, i) => s + (x - mx) * (sorted[i].value - my), 0);
  const den = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
  if (den <= 0) return null;
  return Math.round(((num / den) * 30) * 100) / 100;
}

export function classifyTrainingStatus(input: {
  acwr: number | null;
  vo2Points: readonly { day: string; value: number }[];
  hrvLowDays: number;
  hrvBalanced: boolean | null;
}): TrainingStatusResult | null {
  if (input.acwr == null) return null;
  const c = trainingStatusConfig;
  const trend = vo2Trend(input.vo2Points);
  const rising = trend != null && trend >= c.vo2Change;
  const falling = trend != null && trend <= -c.vo2Change;
  const optimalLoad = input.acwr >= c.optimalLow && input.acwr <= c.optimalHigh;

  let status: TrainingStatusKey;
  if (input.acwr >= c.overreachRatio) status = "overreaching";
  else if (input.hrvLowDays >= 3) status = "strained";
  else if (input.acwr < c.detrainRatio) status = falling ? "detraining" : "recovery";
  else if (rising && optimalLoad) status = "productive";
  else if (rising && input.acwr < c.optimalLow) status = "peaking";
  else if (falling && optimalLoad) status = "unproductive";
  else status = "maintaining";

  return { status, ...META[status], vo2TrendPerMonth: trend };
}
