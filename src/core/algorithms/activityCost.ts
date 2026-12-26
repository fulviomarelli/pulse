// Activity Cost: per sport kind, how far next-morning Recovery sits from rest-day baseline (ported from pulse-mobile).

export const activityCostConfig = {
  minSessions: 4,
  solidSessions: 8,
  maxLookahead: 7,
  tolerance: 3,
  barelyMoves: 1,
  minRestDays: 7,
};

export type CostConfidence = "building" | "solid";

export type ActivityCostItem<K extends string = string> =
  | {
      kind: K;
      sessions: number;
      reason: null;
      change: number;
      nextMorning: number;
      daysToBaseline: number | null;
      confidence: CostConfidence;
    }
  | { kind: K; sessions: number; reason: "not_enough_data" };

export type ActivityCostResult<K extends string = string> = {
  baseline: number | null;
  baselineKind: "rest" | "all";
  baselineDays: number;
  items: ActivityCostItem<K>[];
};

const addDaysUtc = (day: string, delta: number) => {
  const dt = new Date(`${day}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const r1 = (x: number) => Math.round(x * 10) / 10;

export function activityCost<K extends string>(daysByKind: Map<K, Set<string>>, recovery: Map<string, number>): ActivityCostResult<K> {
  const { maxLookahead, minRestDays, minSessions, solidSessions } = activityCostConfig;
  const affected = new Set<string>();
  for (const days of daysByKind.values()) {
    for (const d of days) for (let k = 0; k <= maxLookahead; k++) affected.add(addDaysUtc(d, k));
  }
  const rest = [...recovery].filter(([d]) => !affected.has(d)).map(([, v]) => v);
  const all = [...recovery.values()];
  const baselineKind = rest.length >= minRestDays ? "rest" : "all";
  const base = baselineKind === "rest" ? rest : all;
  const baseline = base.length ? mean(base) : null;

  const measured: Extract<ActivityCostItem<K>, { reason: null }>[] = [];
  const short: Extract<ActivityCostItem<K>, { reason: "not_enough_data" }>[] = [];
  for (const kind of [...daysByKind.keys()].sort()) {
    const days = daysByKind.get(kind)!;
    const next = [...days].flatMap((d) => {
      const v = recovery.get(addDaysUtc(d, 1));
      return v === undefined ? [] : [v];
    });
    if (baseline === null || next.length < minSessions) {
      short.push({ kind, sessions: next.length, reason: "not_enough_data" });
      continue;
    }
    const nextMorning = mean(next);
    measured.push({
      kind,
      sessions: next.length,
      reason: null,
      change: r1(nextMorning - baseline),
      nextMorning: r1(nextMorning),
      daysToBaseline: daysToBaseline(days, recovery, baseline),
      confidence: next.length >= solidSessions ? "solid" : "building",
    });
  }
  measured.sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || +(b.confidence === "solid") - +(a.confidence === "solid") || (a.kind < b.kind ? -1 : 1));
  short.sort((a, b) => b.sessions - a.sessions || (a.kind < b.kind ? -1 : 1));
  return { baseline: baseline === null ? null : r1(baseline), baselineKind, baselineDays: base.length, items: [...measured, ...short] };
}

export function daysToBaseline(days: Set<string>, recovery: Map<string, number>, baseline: number): number | null {
  const { maxLookahead, tolerance } = activityCostConfig;
  for (let k = 1; k <= maxLookahead; k++) {
    const vals = [...days].flatMap((d) => {
      const v = recovery.get(addDaysUtc(d, k));
      return v === undefined ? [] : [v];
    });
    if (vals.length && mean(vals) >= baseline - tolerance) return k;
  }
  return null;
}
