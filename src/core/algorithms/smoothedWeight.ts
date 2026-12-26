// EWMA smoothed weight trend (removes daily water/glycogen fluctuation).

export function smoothWeightSeries(
  points: readonly { day: string; value: number }[],
  alpha = 0.1,
): { day: string; raw: number; trend: number }[] {
  const sorted = [...points].sort((a, b) => (a.day < b.day ? -1 : 1));
  let ema: number | null = null;
  return sorted.map((p) => {
    ema = ema === null ? p.value : ema + alpha * (p.value - ema);
    return { day: p.day, raw: p.value, trend: Math.round(ema * 10) / 10 };
  });
}

export function latestWeightTrend(points: readonly { day: string; value: number }[], alpha = 0.1): number | null {
  const s = smoothWeightSeries(points, alpha);
  return s.at(-1)?.trend ?? null;
}
