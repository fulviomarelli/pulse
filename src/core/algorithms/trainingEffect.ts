// Aerobic Training Effect (0–5) and Recovery Time (hours) from workout HR via Firstbeat EPOC ODE (ported from pulse-mobile).

export const epocConfig = {
  scale: 13.2,
  rise: 4.2,
  k: [
    [0.3, 0.14],
    [0.4, 0.1],
    [0.5, 0.065],
    [0.6, 0.035],
    [0.7, 0.018],
    [0.8, 0.007],
    [0.9, 0.002],
    [1.0, 0],
  ] as readonly (readonly [number, number])[],
  maxStepS: 10,
};

export function epocDecay(i: number): number {
  const ks = epocConfig.k;
  if (i <= ks[0][0]) return ks[0][1];
  for (let j = 1; j < ks.length; j++) {
    const [x1, y1] = ks[j];
    if (i <= x1) {
      const [x0, y0] = ks[j - 1];
      return y0 + ((i - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return ks[ks.length - 1][1];
}

export const intensityOf = (hrrShare: number, vo2max: number): number => {
  const r = 3.5 / Math.max(vo2max, 3.6);
  return Math.min(1.2, Math.max(0, hrrShare) * (1 - r) + r);
};

function epocStep(e: number, i: number, minutes: number): number {
  const a = epocConfig.scale * Math.exp(epocConfig.rise * (i - 1));
  const k = epocDecay(i);
  if (k <= 0) return e + a * minutes;
  const eq = a / k;
  return eq + (e - eq) * Math.exp(-k * minutes);
}

export const steadyEpoc = (i: number, minutes: number): number => epocStep(0, i, minutes);

export function peakEpoc(hr: readonly { ts: number; bpm: number }[], restingHr: number, maxHr: number, vo2max: number): number {
  const reserve = Math.max(1, maxHr - restingHr);
  let e = 0;
  let peak = 0;
  for (let j = 0; j + 1 < hr.length; j++) {
    const dt = Math.min(Math.max(0, hr[j + 1].ts - hr[j].ts), epocConfig.maxStepS) / 60;
    if (dt <= 0) continue;
    e = epocStep(e, intensityOf((hr[j].bpm - restingHr) / reserve, vo2max), dt);
    if (e > peak) peak = e;
  }
  return peak;
}

export function activityClass(vo2max: number, age: number, bmi: number, male: boolean, weeklyHours: number): number {
  const fromVo2 = Math.min(7, Math.max(0, (vo2max - 56.363 + 0.381 * age + 0.754 * bmi - 10.987 * (male ? 1 : 0)) / 1.921));
  const h = weeklyHours;
  const fromHours = h > 15 ? 10 : h > 13 ? 9.5 : h > 11 ? 9 : h > 9 ? 8.5 : h > 7 ? 8 : h >= 5 ? 7.5 : h > 3 ? 7 : h >= 1 ? 6 : h >= 0.5 ? 5 : h > 0 ? 4 : 0;
  return Math.max(fromVo2, fromHours);
}

export function teLines(ac: number): [number, number, number, number, number] {
  const l2 = 3 + 2.4 * ac;
  return [0.3 * l2, l2, 6 + 7.8 * ac, 10 + 18.2 * ac, 15 + 28.7 * ac];
}

export function aerobicTE(epoc: number, ac: number): number {
  const lines = teLines(ac);
  if (!(epoc > 0)) return 0;
  let te: number;
  if (epoc < lines[0]) te = epoc / lines[0];
  else if (epoc >= lines[4]) te = 5;
  else {
    let k = 0;
    while (k < 3 && epoc >= lines[k + 1]) k++;
    te = k + 1 + (epoc - lines[k]) / (lines[k + 1] - lines[k]);
  }
  return Math.round(Math.min(5, te) * 10) / 10;
}

export type TeLabel = "no_benefit" | "minor" | "maintaining" | "improving" | "highly_improving" | "overreaching";
export const teLabel = (te: number): TeLabel =>
  te >= 5 ? "overreaching" : te >= 4 ? "highly_improving" : te >= 3 ? "improving" : te >= 2 ? "maintaining" : te >= 1 ? "minor" : "no_benefit";

export const TE_LABEL_TEXT: Record<TeLabel, string> = {
  no_benefit: "No benefit",
  minor: "Minor",
  maintaining: "Maintaining",
  improving: "Improving",
  highly_improving: "Highly improving",
  overreaching: "Overreaching",
};

export type PrimaryBenefit = "recovery" | "base" | "tempo" | "threshold" | "vo2max";

export function primaryBenefit(te: number, seconds: { below80: number; from80: number; above90: number }): PrimaryBenefit {
  const total = seconds.below80 + seconds.from80;
  if (te < 2 || total <= 0) return "recovery";
  if (te >= 4 && seconds.above90 > 600) return "vo2max";
  const hard = seconds.from80 / total;
  return hard >= 0.5 ? "threshold" : hard >= 0.25 ? "tempo" : "base";
}

export function maxHrSplit(hr: readonly { ts: number; bpm: number }[], maxHr: number) {
  const out = { below80: 0, from80: 0, above90: 0 };
  for (let j = 0; j + 1 < hr.length; j++) {
    const dt = Math.min(Math.max(0, hr[j + 1].ts - hr[j].ts), epocConfig.maxStepS);
    const share = hr[j].bpm / maxHr;
    if (share >= 0.8) out.from80 += dt;
    else out.below80 += dt;
    if (share > 0.9) out.above90 += dt;
  }
  return out;
}

export const recoveryTimeConfig = {
  scaleHours: 72,
  power: 2.32,
  maxHours: 96,
  overlap: 0.25,
  highLoadFactor: 1.15,
  highLoadFrom: 1.5,
};

export function sessionRecoveryHours(te: number): number {
  const c = recoveryTimeConfig;
  return te <= 1 ? 0 : c.scaleHours * ((Math.min(5, te) - 1) / 4) ** c.power;
}
