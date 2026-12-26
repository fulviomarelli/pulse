import { and, eq, gte, lte } from "drizzle-orm";
import { dailyMetrics, dailyScores, exercises, weeklyGoals } from "../db/schema";
import { STRENGTH_TYPES } from "@/core/algorithms/healthspan";
import { addDays } from "../time";
import { type QueryCtx, todayOf } from "./common";
import type { Stage1Day } from "../pipeline/types";

export const DEFAULT_GOALS = {
  sleepHoursTarget: 7.5,
  strainTarget: 12,
  zone13MinTarget: 150,
  zone45MinTarget: 75,
  strengthMinTarget: 60,
  stepsDailyTarget: 8000,
  caloriesDailyTarget: null as number | null,
};

export type GoalProgress = {
  key: string;
  label: string;
  unit: string;
  done: number;
  target: number;
  pct: number;
};

export type GoalsVM = {
  weekStart: string;
  weekEnd: string;
  targets: typeof DEFAULT_GOALS;
  progress: GoalProgress[];
  overallPct: number;
};

/** Monday of the ISO week containing `day`. */
function weekMonday(day: string): string {
  const dt = new Date(`${day}T00:00:00Z`);
  const dow = (dt.getUTCDay() + 6) % 7; // Mon = 0
  return addDays(day, -dow);
}

export async function getGoals(ctx: QueryCtx, day = todayOf(ctx)): Promise<GoalsVM> {
  const weekStart = weekMonday(day);
  const weekEnd = addDays(weekStart, 6);
  const [savedRows, dmRows, dsRows, exRows] = await Promise.all([
    ctx.db.select().from(weeklyGoals).where(eq(weeklyGoals.userId, ctx.userId)),
    ctx.db.select().from(dailyMetrics).where(and(eq(dailyMetrics.userId, ctx.userId), gte(dailyMetrics.day, weekStart), lte(dailyMetrics.day, weekEnd))),
    ctx.db.select({ day: dailyScores.day, strain: dailyScores.strain, sleep: dailyScores.sleep }).from(dailyScores).where(and(eq(dailyScores.userId, ctx.userId), gte(dailyScores.day, weekStart), lte(dailyScores.day, weekEnd))),
    ctx.db.select().from(exercises).where(and(eq(exercises.userId, ctx.userId), gte(exercises.day, weekStart), lte(exercises.day, weekEnd))),
  ]);

  const g = savedRows[0];
  const targets = {
    sleepHoursTarget: g?.sleepHoursTarget ?? DEFAULT_GOALS.sleepHoursTarget,
    strainTarget: g?.strainTarget ?? DEFAULT_GOALS.strainTarget,
    zone13MinTarget: g?.zone13MinTarget ?? DEFAULT_GOALS.zone13MinTarget,
    zone45MinTarget: g?.zone45MinTarget ?? DEFAULT_GOALS.zone45MinTarget,
    strengthMinTarget: g?.strengthMinTarget ?? DEFAULT_GOALS.strengthMinTarget,
    stepsDailyTarget: g?.stepsDailyTarget ?? DEFAULT_GOALS.stepsDailyTarget,
    caloriesDailyTarget: g?.caloriesDailyTarget ?? DEFAULT_GOALS.caloriesDailyTarget,
  };

  let zone13Min = 0;
  let zone45Min = 0;
  for (const r of dsRows) {
    const s1 = r.strain as Stage1Day | null;
    if (s1?.zoneSeconds?.length === 5) {
      zone13Min += (s1.zoneSeconds[0] + s1.zoneSeconds[1] + s1.zoneSeconds[2]) / 60;
      zone45Min += (s1.zoneSeconds[3] + s1.zoneSeconds[4]) / 60;
    }
  }
  const strengthMin = exRows
    .filter((e) => STRENGTH_TYPES.test(e.type))
    .reduce((s, e) => s + Math.max(0, (e.endTs - e.startTs) / 60), 0);
  const stepsTotal = dmRows.reduce((s, r) => s + (r.steps ?? 0), 0);
  const stepsTargetWeek = targets.stepsDailyTarget * 7;
  const sleepAvg = (() => {
    const mins = dsRows
      .map((r) => (r.sleep as { main?: { asleepMin?: number } } | null)?.main?.asleepMin)
      .filter((v): v is number => v != null);
    return mins.length ? mins.reduce((a, b) => a + b, 0) / mins.length / 60 : 0;
  })();

  const item = (key: string, label: string, unit: string, done: number, target: number): GoalProgress => ({
    key,
    label,
    unit,
    done: Math.round(done * 10) / 10,
    target,
    pct: target > 0 ? Math.min(100, Math.round((done / target) * 100)) : 0,
  });

  const progress: GoalProgress[] = [
    item("zone13", "HR Zones 1–3", "min", zone13Min, targets.zone13MinTarget),
    item("zone45", "HR Zones 4–5", "min", zone45Min, targets.zone45MinTarget),
    item("strength", "Strength training", "min", strengthMin, targets.strengthMinTarget),
    item("steps", "Weekly steps", "steps", stepsTotal, stepsTargetWeek),
    item("sleep", "Avg sleep / night", "h", sleepAvg, targets.sleepHoursTarget),
  ];
  const overallPct = Math.round(progress.reduce((s, p) => s + p.pct, 0) / progress.length);
  return { weekStart, weekEnd, targets, progress, overallPct };
}
