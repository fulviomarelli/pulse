import { and, desc, eq, gte, lte } from "drizzle-orm";
import {
  bloodPressureBadge,
  BP_CATEGORIES,
  BP_CATEGORY_META,
  classifyBloodPressure as classifyBpKey,
  type BloodPressureCategory,
  type BpGuideline,
} from "@/core/scoring/bloodPressure";
import { bloodPressureReadings, bodyCompositionReadings } from "../db/schema";
import { addDays, wall } from "../time";
import { ms, type QueryCtx } from "./common";
import type { ChipTone } from "./types";

export type BpCategory = { label: string; tone: ChipTone };

/** Classification following the selected guideline (ESH 2023 default, or AHA/ACC 2017). */
export function classifyBloodPressure(systolic: number, diastolic: number, guideline: BpGuideline = "esh"): BpCategory {
  const b = bloodPressureBadge(systolic, diastolic, guideline);
  return { label: b.label, tone: b.tone };
}

export type BpReadingVM = {
  id: number;
  at: number;
  day: string;
  time: string;
  systolic: number;
  diastolic: number;
  pulseBpm: number | null;
  position: string | null;
  arm: string | null;
  notes: string | null;
  source: string;
  category: BpCategory;
};

export type BloodPressureSummaryVM = {
  latest: BpReadingVM | null;
  avg7d: { systolic: number; diastolic: number; count: number } | null;
  avg30d: { systolic: number; diastolic: number; count: number } | null;
  dayReadings: BpReadingVM[];
  recent: BpReadingVM[];
};

const avgPair = (rows: { systolic: number; diastolic: number }[]) =>
  rows.length
    ? {
        systolic: Math.round(rows.reduce((s, r) => s + r.systolic, 0) / rows.length),
        diastolic: Math.round(rows.reduce((s, r) => s + r.diastolic, 0) / rows.length),
        count: rows.length,
      }
    : null;

export async function getBloodPressureSummary(day: string, ctx: QueryCtx): Promise<BloodPressureSummaryVM> {
  const b = bloodPressureReadings;
  const rows = await ctx.db
    .select()
    .from(b)
    .where(and(eq(b.userId, ctx.userId), lte(b.day, day)))
    .orderBy(desc(b.measuredAt))
    .limit(500);
  const toVM = (r: typeof rows[number]): BpReadingVM => ({
    id: r.id,
    at: ms(r.measuredAt),
    day: r.day,
    time: wall(r.measuredAt, ctx.timeZone).time.slice(0, 5),
    systolic: r.systolic,
    diastolic: r.diastolic,
    pulseBpm: r.pulseBpm,
    position: r.position,
    arm: r.arm,
    notes: r.notes,
    source: r.source,
    category: classifyBloodPressure(r.systolic, r.diastolic, ctx.profile.bpGuideline),
  });
  const vms = rows.map(toVM);
  const d7 = addDays(day, -6);
  const d30 = addDays(day, -29);
  return {
    latest: vms[0] ?? null,
    avg7d: avgPair(vms.filter((r) => r.day >= d7)),
    avg30d: avgPair(vms.filter((r) => r.day >= d30)),
    dayReadings: vms.filter((r) => r.day === day),
    recent: vms.slice(0, 15),
  };
}

export async function getBodyCompositionLatest(day: string, ctx: QueryCtx) {
  const c = bodyCompositionReadings;
  const rows = await ctx.db
    .select()
    .from(c)
    .where(and(eq(c.userId, ctx.userId), lte(c.day, day)))
    .orderBy(desc(c.measuredAt))
    .limit(100);
  const pick = (fn: (r: typeof rows[number]) => number | null) => {
    const r = rows.find((x) => fn(x) != null);
    return r ? { value: fn(r)!, day: r.day, at: ms(r.measuredAt) } : null;
  };
  return {
    leanMassKg: pick((r) => r.leanMassKg),
    boneMassKg: pick((r) => r.boneMassKg),
    bodyWaterPct: pick((r) => r.bodyWaterPct),
  };
}

export async function getBloodPressureRange(fromDay: string, toDay: string, ctx: QueryCtx) {
  const b = bloodPressureReadings;
  return ctx.db
    .select()
    .from(b)
    .where(and(eq(b.userId, ctx.userId), gte(b.day, fromDay), lte(b.day, toDay)))
    .orderBy(desc(b.measuredAt));
}

export type BloodPressureHistoryPoint = {
  day: string;
  systolic: number;
  diastolic: number;
  count: number;
  category: BloodPressureCategory;
};

export type BloodPressureDetailVM = {
  summary: BloodPressureSummaryVM;
  guideline: BpGuideline;
  dayStats: {
    avgSystolic: number;
    avgDiastolic: number;
    minSystolic: number;
    maxSystolic: number;
    minDiastolic: number;
    maxDiastolic: number;
    count: number;
  } | null;
  history: BloodPressureHistoryPoint[];
  distribution30d: { category: BloodPressureCategory; label: string; tone: ChipTone; count: number; pct: number }[];
};

export async function getBloodPressureDetail(day: string, ctx: QueryCtx): Promise<BloodPressureDetailVM> {
  const guideline = ctx.profile.bpGuideline;
  const fromYear = addDays(day, -364);
  const d30 = addDays(day, -29);
  const [summary, rows] = await Promise.all([
    getBloodPressureSummary(day, ctx),
    getBloodPressureRange(fromYear, day, ctx),
  ]);

  const byDay = new Map<string, { sys: number[]; dia: number[] }>();
  for (const r of rows) {
    const bucket = byDay.get(r.day) ?? { sys: [], dia: [] };
    bucket.sys.push(r.systolic);
    bucket.dia.push(r.diastolic);
    byDay.set(r.day, bucket);
  }

  const history: BloodPressureHistoryPoint[] = [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([d, b]) => {
      const systolic = Math.round(b.sys.reduce((s, v) => s + v, 0) / b.sys.length);
      const diastolic = Math.round(b.dia.reduce((s, v) => s + v, 0) / b.dia.length);
      return { day: d, systolic, diastolic, count: b.sys.length, category: classifyBpKey(systolic, diastolic, guideline) };
    });

  const dayRows = rows.filter((r) => r.day === day);
  const dayStats = dayRows.length
    ? {
        avgSystolic: Math.round(dayRows.reduce((s, r) => s + r.systolic, 0) / dayRows.length),
        avgDiastolic: Math.round(dayRows.reduce((s, r) => s + r.diastolic, 0) / dayRows.length),
        minSystolic: Math.min(...dayRows.map((r) => r.systolic)),
        maxSystolic: Math.max(...dayRows.map((r) => r.systolic)),
        minDiastolic: Math.min(...dayRows.map((r) => r.diastolic)),
        maxDiastolic: Math.max(...dayRows.map((r) => r.diastolic)),
        count: dayRows.length,
      }
    : null;

  const recent30 = rows.filter((r) => r.day >= d30);
  const counts = new Map<BloodPressureCategory, number>();
  for (const r of recent30) {
    const c = classifyBpKey(r.systolic, r.diastolic, guideline);
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const total30 = recent30.length;
  const distribution30d = BP_CATEGORIES[guideline].map((cat) => {
    const count = counts.get(cat) ?? 0;
    const meta = BP_CATEGORY_META[cat];
    return {
      category: cat,
      label: meta.label,
      tone: meta.tone,
      count,
      pct: total30 > 0 ? Math.round((count / total30) * 100) : 0,
    };
  });

  return { summary, guideline, dayStats, history, distribution30d };
}
