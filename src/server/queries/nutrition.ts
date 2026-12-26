import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import type { LogData } from "@/lib/log";
import { dailyMetrics, dailyValues, loggedEntries } from "../db/schema";
import { addDays } from "../time";
import { type QueryCtx, todayOf } from "./common";

export type RecentFood = {
  key: string;
  name: string;
  meal: LogData["nutrition-log"]["meal"];
  kcal: number;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
  count: number;
};

export type NutritionBalanceDay = {
  day: string;
  eaten: number | null;
  burned: number | null;
  delta: number | null;
};

export type NutritionVM = {
  day: string;
  today: string;
  macros: { kcal: number; protein: number; carbs: number; fat: number };
  burnedToday: number | null;
  balanceDays: NutritionBalanceDay[];
  recentFoods: RecentFood[];
  yesterdayFoodCount: number;
};

export async function getNutrition(ctx: QueryCtx, day = todayOf(ctx)): Promise<NutritionVM> {
  const today = todayOf(ctx);
  const from30 = addDays(day, -29);
  const from14 = addDays(day, -13);
  const yesterday = addDays(day, -1);

  const [dvRows, dmRows, foodRows] = await Promise.all([
    ctx.db
      .select()
      .from(dailyValues)
      .where(and(eq(dailyValues.userId, ctx.userId), gte(dailyValues.day, from14), lte(dailyValues.day, day), inArray(dailyValues.key, ["calories_in", "protein", "carbs", "fat"]))),
    ctx.db
      .select({ day: dailyMetrics.day, calories: dailyMetrics.calories })
      .from(dailyMetrics)
      .where(and(eq(dailyMetrics.userId, ctx.userId), gte(dailyMetrics.day, from14), lte(dailyMetrics.day, day))),
    ctx.db
      .select()
      .from(loggedEntries)
      .where(and(eq(loggedEntries.userId, ctx.userId), eq(loggedEntries.type, "nutrition-log"), gte(loggedEntries.day, from30), lte(loggedEntries.day, day)))
      .orderBy(desc(loggedEntries.ts)),
  ]);

  const dvMap = new Map<string, number>();
  for (const r of dvRows) dvMap.set(`${r.day}:${r.key}`, r.value);
  const dmMap = new Map<string, number>();
  for (const r of dmRows) if (r.calories != null) dmMap.set(r.day, r.calories);

  const balanceDays: NutritionBalanceDay[] = [];
  for (let d = from14; d <= day; d = addDays(d, 1)) {
    const eaten = dvMap.get(`${d}:calories_in`) ?? null;
    const burned = dmMap.get(d) ?? null;
    balanceDays.push({
      day: d,
      eaten: eaten == null ? null : Math.round(eaten),
      burned: burned == null ? null : Math.round(burned),
      delta: eaten != null && burned != null ? Math.round(eaten - burned) : null,
    });
  }

  const todayFoods = foodRows.filter((f) => f.day === day);
  const sumMacro = (k: "kcal" | "protein" | "carbs" | "fat") =>
    todayFoods.reduce((s, r) => s + ((r.data as LogData["nutrition-log"])[k] ?? 0), 0);
  const macros = {
    kcal: Math.round(dvMap.get(`${day}:calories_in`) ?? sumMacro("kcal")),
    protein: Math.round(dvMap.get(`${day}:protein`) ?? sumMacro("protein")),
    carbs: Math.round(dvMap.get(`${day}:carbs`) ?? sumMacro("carbs")),
    fat: Math.round(dvMap.get(`${day}:fat`) ?? sumMacro("fat")),
  };

  const recentMap = new Map<string, RecentFood>();
  for (const r of foodRows) {
    const f = r.data as LogData["nutrition-log"];
    const name = f.name?.trim();
    if (!name) continue;
    const key = `${name.toLowerCase()}:${Math.round(f.kcal)}`;
    const prev = recentMap.get(key);
    if (prev) prev.count++;
    else recentMap.set(key, { key, name, meal: f.meal, kcal: Math.round(f.kcal), protein: f.protein, carbs: f.carbs, fat: f.fat, count: 1 });
  }
  const recentFoods = [...recentMap.values()].sort((a, b) => b.count - a.count).slice(0, 12);

  return {
    day,
    today,
    macros,
    burnedToday: dmMap.get(day) != null ? Math.round(dmMap.get(day)!) : null,
    balanceDays,
    recentFoods,
    yesterdayFoodCount: foodRows.filter((r) => r.day === yesterday).length,
  };
}
