// HRV Status (7-day ln-RMSSD average vs 60-night baseline; ported from pulse-mobile).

export const hrvStatusConfig = {
  weekNights: 7,
  minWeekNights: 4,
  baselineNights: 60,
  minBaselineNights: 14,
  balancedSd: 0.75,
  lowSd: 1.5,
  minSd: 0.05,
};

export type HrvStatusKind = "balanced" | "unbalanced" | "low";

export type HrvStatus =
  | {
      status: HrvStatusKind;
      direction: "high" | "low" | null;
      lastNight: number | null;
      weekAverage: number;
      band: { low: number; high: number };
      lowLine: number;
      baselineNights: number;
    }
  | { status: null; reason: "building"; baselineNights: number; lastNight: number | null }
  | { status: null; reason: "no_recent"; baselineNights: number; lastNight: number | null };

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sampleSd = (xs: number[]) => {
  const m = mean(xs);
  return xs.length > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)) : 0;
};

/** `nights`: nightly HRV (ms), oldest first, last entry being today. */
export function hrvStatus(nights: readonly (number | null)[]): HrvStatus {
  const c = hrvStatusConfig;
  const ln = (v: number | null) => (v != null && v > 0 ? Math.log(v) : null);
  const lastNight = nights.at(-1) ?? null;
  const week = nights.slice(-c.weekNights).map(ln).filter((v): v is number => v != null);
  const base = nights
    .slice(-(c.weekNights + c.baselineNights), -c.weekNights)
    .map(ln)
    .filter((v): v is number => v != null);
  if (base.length < c.minBaselineNights) return { status: null, reason: "building", baselineNights: base.length, lastNight };
  if (week.length < c.minWeekNights) return { status: null, reason: "no_recent", baselineNights: base.length, lastNight };
  const mu = mean(base);
  const sd = Math.max(sampleSd(base), c.minSd);
  const m7 = mean(week);
  const band = { low: Math.exp(mu - c.balancedSd * sd), high: Math.exp(mu + c.balancedSd * sd) };
  const lowLine = Math.exp(mu - c.lowSd * sd);
  const weekAverage = Math.exp(m7);
  const status: HrvStatusKind =
    m7 < mu - c.lowSd * sd ? "low" : m7 >= mu - c.balancedSd * sd && m7 <= mu + c.balancedSd * sd ? "balanced" : "unbalanced";
  const direction = status === "unbalanced" ? (m7 > mu ? "high" : "low") : null;
  return { status, direction, lastNight, weekAverage, band, lowLine, baselineNights: base.length };
}
