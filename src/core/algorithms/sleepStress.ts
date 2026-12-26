// Sleep Stress proxy from per-minute sleeping heart rate (ported from pulse-mobile).
// An asleep minute is stressed when HR stays above the night's calm level (20th percentile)
// by at least max(6 bpm, 8% HRR) for a sustained stretch (>= 3 min, gaps <= 5 min allowed).

export const sleepStressConfig = {
  calmPercentile: 0.2,
  minLiftBpm: 6,
  liftHrr: 0.08,
  minRunMin: 3,
  maxGapMin: 5,
  minMinutes: 60,
};

export type SleepStressResult = {
  pct: number;
  stressedMin: number;
  mediumMin: number;
  lowMin: number;
  minutes: number;
  /** Minute-by-minute stress level on 0–3 scale (null where awake or HR missing). */
  series: (number | null)[];
};

function quantile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function computeSleepStress(
  hr: readonly (number | null)[],
  asleep: readonly boolean[],
  restingHr: number,
  maxHr: number,
): SleepStressResult | null {
  const c = sleepStressConfig;
  const minutes: number[] = [];
  for (let m = 0; m < hr.length; m++) if (asleep[m] && hr[m] != null) minutes.push(m);
  if (minutes.length < c.minMinutes) return null;

  const calm = quantile(minutes.map((m) => hr[m]!).sort((a, b) => a - b), c.calmPercentile);
  const lift = Math.max(c.minLiftBpm, c.liftHrr * Math.max(0, maxHr - restingHr));
  const highThreshold = calm + lift;
  const medThreshold = calm + lift * 0.5;

  const highMask = new Array<boolean>(hr.length).fill(false);
  let run: number[] = [];
  const close = () => {
    if (run.length && run[run.length - 1] - run[0] + 1 >= c.minRunMin) {
      for (const idx of run) highMask[idx] = true;
    }
    run = [];
  };
  for (const m of minutes) {
    if (hr[m]! >= highThreshold) {
      if (run.length && m - run[run.length - 1] - 1 > c.maxGapMin) close();
      run.push(m);
    } else close();
  }
  close();

  const series = new Array<number | null>(hr.length).fill(null);
  let high = 0;
  let medium = 0;
  let low = 0;
  for (const m of minutes) {
    const bpm = hr[m]!;
    if (highMask[m]) {
      high++;
      series[m] = Math.min(3, 2 + (bpm - highThreshold) / Math.max(1, lift));
    } else if (bpm >= medThreshold) {
      medium++;
      series[m] = 1 + (bpm - medThreshold) / Math.max(1, highThreshold - medThreshold);
    } else {
      low++;
      series[m] = Math.max(0, (bpm - calm) / Math.max(1, medThreshold - calm));
    }
  }

  return {
    pct: Math.round((1000 * high) / minutes.length) / 10,
    stressedMin: high,
    mediumMin: medium,
    lowMin: low,
    minutes: minutes.length,
    series,
  };
}
