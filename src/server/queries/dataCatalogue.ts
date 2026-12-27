// Complete /data catalogue (6 macro-categories, all raw + calculated metrics) and
// time-series loader for calculated/body-composition indices displayed at /metric/[key].
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { STRENGTH_TYPES } from "@/core/algorithms/healthspan";
import { formatBloodPressure } from "@/core/scoring/bloodPressure";
import { toStrainScale } from "@/core/scoring/strain";
import { evaluateCkmProfile } from "@/core/algorithms/ckm";
import { bodyCompositionReadings, dailyMetrics, dailyValues, exercises, labResults } from "../db/schema";
import { addDays } from "../time";
import { getBloodPressureSummary, getBodyCompositionLatest } from "./bloodPressure";
import { loadDays, todayOf, type QueryCtx } from "./common";

export type DataCatalogueItem = {
  key: string;
  label: string;
  valueText: string;
  unit: string | null;
  caption: string | null;
  tone: "optimal" | "warning" | "alert" | "neutral";
  href: string;
  hasData: boolean;
};

export type DataCatalogueGroup = {
  key: string;
  label: string;
  description: string;
  items: DataCatalogueItem[];
};

export type DataCatalogueVM = {
  day: string;
  totalCount: number;
  withDataCount: number;
  groups: DataCatalogueGroup[];
};

export const CALC_DETAIL_KEYS = [
  "acwr",
  "atl",
  "ctl",
  "pulse_age",
  "rem_min",
  "deep_min",
  "hr_recovery",
  "body_water",
  "bone_mass",
  "lean_mass",
] as const;

export type CalcDetailKey = (typeof CALC_DETAIL_KEYS)[number];
export const isCalcDetailKey = (k: string): k is CalcDetailKey =>
  (CALC_DETAIL_KEYS as readonly string[]).includes(k);

export const CALC_META: Record<CalcDetailKey, { label: string; unit: string; about: string }> = {
  acwr: { label: "Training load ratio (ACWR)", unit: "ratio", about: "Acute (7-day) divided by chronic (28-day) training load. 0.8–1.3 is typically optimal." },
  atl: { label: "Acute load (ATL)", unit: "strain", about: "Short-term fatigue proxy from recent daily strain." },
  ctl: { label: "Chronic load (CTL)", unit: "strain", about: "Longer-term fitness proxy from rolling strain." },
  pulse_age: { label: "Pulse Age", unit: "years", about: "Estimated physiological age from Sleep, Activity, and Heartspan factors." },
  rem_min: { label: "REM sleep", unit: "min", about: "Minutes spent in REM sleep during your main sleep session." },
  deep_min: { label: "Deep sleep", unit: "min", about: "Minutes spent in slow-wave deep sleep during your main sleep session." },
  hr_recovery: { label: "HR recovery (60s)", unit: "bpm", about: "Heart-rate drop in the first 60 seconds after stopping a qualifying workout." },
  body_water: { label: "Body water", unit: "%", about: "Body water percentage from smart scale / Health Connect." },
  bone_mass: { label: "Bone mass", unit: "kg", about: "Estimated bone mineral mass from smart scale / Health Connect." },
  lean_mass: { label: "Lean body mass", unit: "kg", about: "Fat-free body mass from smart scale / Health Connect." },
};

const round = (v: number, dp = 1) => Math.round(v * 10 ** dp) / 10 ** dp;
const fmt = (v: number | null | undefined, dp = 1): string => (v == null || !Number.isFinite(v) ? "—" : String(round(v, dp)));

export type CalculatedMetricVM = {
  key: CalcDetailKey;
  label: string;
  unit: string;
  about: string;
  latest: number | null;
  latestDay: string | null;
  avg30: number | null;
  min30: number | null;
  max30: number | null;
  points: { day: string; value: number }[];
};

export async function getCalculatedMetricDetail(key: CalcDetailKey, day: string, ctx: QueryCtx): Promise<CalculatedMetricVM> {
  const from = addDays(day, -364);
  const meta = CALC_META[key];
  let points: { day: string; value: number }[] = [];

  if (key === "body_water" || key === "bone_mass" || key === "lean_mass") {
    const rows = await ctx.db
      .select()
      .from(bodyCompositionReadings)
      .where(and(eq(bodyCompositionReadings.userId, ctx.userId), gte(bodyCompositionReadings.day, from), lte(bodyCompositionReadings.day, day)))
      .orderBy(bodyCompositionReadings.day);
    const byDay = new Map<string, number>();
    for (const r of rows) {
      const val = key === "body_water" ? r.bodyWaterPct : key === "bone_mass" ? r.boneMassKg : r.leanMassKg;
      if (val != null) byDay.set(r.day, round(val, 2));
    }
    points = [...byDay.entries()].map(([d, value]) => ({ day: d, value }));
  } else {
    const rows = await loadDays(ctx, from, day);
    for (let d = from; d <= day; d = addDays(d, 1)) {
      const r = rows.get(d);
      if (!r) continue;
      let val: number | null = null;
      if (key === "acwr") val = r.trainingLoad?.acwr ?? null;
      else if (key === "atl") val = r.trainingLoad?.atl ?? null;
      else if (key === "ctl") val = r.trainingLoad?.ctl ?? null;
      else if (key === "pulse_age") val = r.healthspan?.reason === null ? r.healthspan.pulseAge : null;
      else if (key === "rem_min") val = r.sleep?.main?.remMin ?? null;
      else if (key === "deep_min") val = r.sleep?.main?.deepMin ?? null;
      else if (key === "hr_recovery") {
        const hrs = r.activities.map((a) => a.hrr?.after1Minute).filter((v): v is number => v != null);
        val = hrs.length ? hrs.reduce((a, b) => a + b, 0) / hrs.length : null;
      }
      if (val != null && Number.isFinite(val)) points.push({ day: d, value: round(val, key === "acwr" ? 2 : 1) });
    }
  }

  const last = points[points.length - 1] ?? null;
  const d30 = addDays(day, -29);
  const p30 = points.filter((p) => p.day >= d30).map((p) => p.value);
  return {
    key,
    label: meta.label,
    unit: meta.unit,
    about: meta.about,
    latest: last?.value ?? null,
    latestDay: last?.day ?? null,
    avg30: p30.length ? round(p30.reduce((a, b) => a + b, 0) / p30.length, 2) : null,
    min30: p30.length ? round(Math.min(...p30), 2) : null,
    max30: p30.length ? round(Math.max(...p30), 2) : null,
    points,
  };
}

export async function getDataCatalogue(ctx: QueryCtx, day = todayOf(ctx)): Promise<DataCatalogueVM> {
  const d7 = addDays(day, -6);
  const d30 = addDays(day, -29);
  const [days, dvRows, dmRows, bp, bc, exRows, latestLabRows] = await Promise.all([
    loadDays(ctx, d30, day),
    ctx.db
      .select()
      .from(dailyValues)
      .where(and(eq(dailyValues.userId, ctx.userId), gte(dailyValues.day, d30), lte(dailyValues.day, day))),
    ctx.db
      .select()
      .from(dailyMetrics)
      .where(and(eq(dailyMetrics.userId, ctx.userId), gte(dailyMetrics.day, d30), lte(dailyMetrics.day, day)))
      .orderBy(desc(dailyMetrics.day)),
    getBloodPressureSummary(day, ctx),
    getBodyCompositionLatest(day, ctx),
    ctx.db
      .select({ day: exercises.day, type: exercises.type, startTs: exercises.startTs, endTs: exercises.endTs })
      .from(exercises)
      .where(and(eq(exercises.userId, ctx.userId), gte(exercises.day, d7), lte(exercises.day, day))),
    ctx.db
      .select()
      .from(labResults)
      .where(and(eq(labResults.userId, ctx.userId), gte(labResults.day, addDays(day, -364)), lte(labResults.day, day)))
      .orderBy(desc(labResults.day), desc(labResults.measuredAt))
      .limit(1),
  ]);
  const latestLab = latestLabRows[0] ?? null;
  const ckm = evaluateCkmProfile(
    latestLab ? { day: latestLab.day, cholHdlRatio: latestLab.cholHdlRatio, egfr: latestLab.egfr, homaIr: latestLab.homaIr } : null,
  );
  const ckmTone = (status: string): DataCatalogueItem["tone"] =>
    status === "optimal" ? "optimal" : status === "borderline" ? "warning" : status === "impaired" ? "alert" : "neutral";

  const todayRow = days.get(day);
  const dvLatest = (key: string) => {
    const match = dvRows.filter((r) => r.key === key).sort((a, b) => b.day.localeCompare(a.day))[0];
    return match ?? null;
  };
  const dmLatest = <K extends keyof (typeof dmRows)[number]>(k: K) => {
    const match = dmRows.find((r) => r[k] != null);
    return match ? { day: match.day, value: match[k] as number } : null;
  };

  let z13Week = 0;
  let z45Week = 0;
  for (let d = d7; d <= day; d = addDays(d, 1)) {
    const z = days.get(d)?.s1?.zoneSeconds;
    if (z?.length === 5) {
      z13Week += (z[0] + z[1] + z[2]) / 60;
      z45Week += (z[3] + z[4]) / 60;
    }
  }
  const strengthWeek = exRows
    .filter((e) => STRENGTH_TYPES.test(e.type))
    .reduce((s, e) => s + Math.round((e.endTs - e.startTs) / 60), 0);

  const item = (
    key: string,
    label: string,
    raw: number | null | undefined,
    unit: string | null,
    href: string,
    dp = 0,
    caption: string | null = null,
    tone: DataCatalogueItem["tone"] = "neutral",
  ): DataCatalogueItem => ({
    key,
    label,
    valueText: fmt(raw, dp),
    unit,
    caption,
    tone,
    href,
    hasData: raw != null && Number.isFinite(raw),
  });

  const dvItem = (key: string, label: string, unit: string, dp = 0, href = `/metric/${key}`): DataCatalogueItem => {
    const r = dvLatest(key);
    return item(key, label, r?.value ?? null, unit, href, dp, r ? r.day : null);
  };

  const hrrToday = todayRow?.activities.map((a) => a.hrr?.after1Minute).filter((v): v is number => v != null) ?? [];
  const hrrAvg = hrrToday.length ? hrrToday.reduce((a, b) => a + b, 0) / hrrToday.length : null;
  const mainSleep = todayRow?.sleep?.main;
  const restorativePct =
    mainSleep && mainSleep.asleepMin > 0 && mainSleep.remMin != null && mainSleep.deepMin != null
      ? ((mainSleep.remMin + mainSleep.deepMin) / mainSleep.asleepMin) * 100
      : null;

  const rec = todayRow?.recovery?.value ?? null;
  const recTone: DataCatalogueItem["tone"] = rec == null ? "neutral" : rec >= 67 ? "optimal" : rec >= 34 ? "warning" : "alert";
  const acwr = todayRow?.trainingLoad?.acwr ?? null;
  const acwrTone: DataCatalogueItem["tone"] = acwr == null ? "neutral" : acwr >= 0.8 && acwr <= 1.3 ? "optimal" : acwr > 1.5 ? "alert" : "warning";

  const vo2 = dmLatest("vo2maxRun") ?? dmLatest("vo2maxDaily") ?? dmLatest("vo2maxGeneric");

  const groups: DataCatalogueGroup[] = [
    {
      key: "recovery",
      label: "Recovery & Sleep",
      description: "Daily readiness, sleep architecture, and autonomic recovery.",
      items: [
        item("recovery", "Recovery", rec, "%", "/trend/recovery", 0, null, recTone),
        item("hrv", "HRV", dmLatest("hrvMs")?.value ?? null, "ms", "/metric/hrv", 0, dmLatest("hrvMs")?.day ?? null),
        item("sleep", "Sleep performance", todayRow?.sleep?.performance ?? null, "%", "/trend/sleep", 0),
        item("hours", "Hours of sleep", mainSleep ? mainSleep.asleepMin / 60 : null, "h", "/trend/hours", 1),
        item("debt", "Sleep debt", todayRow?.sleep?.debtMin ?? null, "min", "/trend/hours_need", 0),
        item("consistency", "Sleep consistency", todayRow?.sleep?.consistency ?? null, "%", "/trend/consistency", 0),
        item("efficiency", "Sleep efficiency", mainSleep?.efficiency ?? null, "%", "/trend/efficiency", 0),
        item("restorative_pct", "Restorative sleep", restorativePct, "%", "/trend/restorative", 0),
        item("sleep_stress", "Sleep stress", todayRow?.stress?.average ?? null, "score", "/trend/sleep_stress", 1),
        item("rem_min", "REM sleep", mainSleep?.remMin ?? null, "min", "/metric/rem_min", 0),
        item("deep_min", "Deep sleep", mainSleep?.deepMin ?? null, "min", "/metric/deep_min", 0),
      ],
    },
    {
      key: "heart",
      label: "Heart & Blood Pressure",
      description: "Blood pressure, resting heart rate, and post-exercise recovery.",
      items: [
        {
          key: "blood_pressure",
          label: "Blood pressure",
          valueText: bp.latest ? formatBloodPressure(bp.latest.systolic, bp.latest.diastolic) : "—",
          unit: "mmHg",
          caption: bp.latest ? `${bp.latest.category.label} · ${bp.latest.day}` : null,
          tone: bp.latest?.category.tone ?? "neutral",
          href: "/metric/blood_pressure",
          hasData: bp.latest !== null,
        },
        item("rhr", "Resting heart rate", dmLatest("rhrBpm")?.value ?? null, "bpm", "/metric/rhr", 0, dmLatest("rhrBpm")?.day ?? null),
        dvItem("avg_hr", "Average HR", "bpm", 0),
        dvItem("min_hr", "Min HR", "bpm", 0),
        dvItem("max_hr", "Max HR", "bpm", 0),
        item("hr_recovery", "HR recovery (60s)", hrrAvg, "bpm", "/metric/hr_recovery", 0),
      ],
    },
    {
      key: "training",
      label: "Training & Load",
      description: "Strain, ACWR load balance, VO2max, Pulse Age, and HR zones.",
      items: [
        item("strain", "Day strain", todayRow?.s1?.effort != null ? toStrainScale(todayRow.s1.effort) : null, "0–21", "/trend/strain", 1),
        item("acwr", "Load ratio (ACWR)", acwr, "ratio", "/metric/acwr", 2, todayRow?.trainingLoad?.state ?? null, acwrTone),
        item("atl", "Acute load (ATL)", todayRow?.trainingLoad?.atl ?? null, "strain", "/metric/atl", 1),
        item("ctl", "Chronic load (CTL)", todayRow?.trainingLoad?.ctl ?? null, "strain", "/metric/ctl", 1),
        item("vo2max", "VO2 max", vo2?.value ?? (todayRow?.fitness?.reason === null ? todayRow.fitness.vo2max : null), "ml/kg/min", "/trend/vo2max", 1, vo2?.day ?? null),
        item("pulse_age", "Pulse Age", todayRow?.healthspan?.reason === null ? todayRow.healthspan.pulseAge : null, "yrs", "/metric/pulse_age", 1),
        item("zones13", "HR zones 1–3 (7d)", Math.round(z13Week), "min", "/trend/zones13", 0),
        item("zones45", "HR zones 4–5 (7d)", Math.round(z45Week), "min", "/trend/zones45", 0),
        item("strength", "Strength time (7d)", strengthWeek, "min", "/trend/strength", 0),
        dvItem("zone_kcal_light", "Zone kcal (Light)", "kcal", 0),
        dvItem("zone_kcal_moderate", "Zone kcal (Moderate)", "kcal", 0),
        dvItem("zone_kcal_vigorous", "Zone kcal (Vigorous)", "kcal", 0),
        dvItem("zone_kcal_peak", "Zone kcal (Peak)", "kcal", 0),
      ],
    },
    {
      key: "activity",
      label: "Activity & Movement",
      description: "Daily movement, intensity minutes, energy burn, and swimming.",
      items: [
        item("steps", "Steps", dmLatest("steps")?.value ?? null, "steps", "/metric/steps", 0, dmLatest("steps")?.day ?? null),
        dvItem("distance", "Distance", "km", 2),
        dvItem("active_minutes", "Active minutes", "min", 0),
        dvItem("light_minutes", "Light minutes", "min", 0),
        dvItem("sedentary_minutes", "Sedentary minutes", "min", 0),
        dvItem("azm", "Active Zone Minutes", "min", 0),
        dvItem("floors", "Floors climbed", "floors", 0),
        dvItem("elevation", "Elevation gain", "m", 0),
        item("calories", "Total calories", dmLatest("calories")?.value ?? null, "kcal", "/metric/calories", 0, dmLatest("calories")?.day ?? null),
        dvItem("active_calories", "Active calories", "kcal", 0),
        dvItem("swim_strokes", "Swim strokes", "strokes", 0),
      ],
    },
    {
      key: "body",
      label: "Body & Composition",
      description: "Weight, body fat, lean mass, bone mass, and hydration.",
      items: [
        item("weight", "Weight", dmLatest("weightKg")?.value ?? null, "kg", "/metric/weight", 1, dmLatest("weightKg")?.day ?? null),
        item("body_fat", "Body fat", dmLatest("bodyFatPct")?.value ?? null, "%", "/metric/body_fat", 1, dmLatest("bodyFatPct")?.day ?? null),
        item("lean_mass", "Lean body mass", bc.leanMassKg?.value ?? null, "kg", "/metric/lean_mass", 1, bc.leanMassKg?.day ?? null),
        item("bone_mass", "Bone mass", bc.boneMassKg?.value ?? null, "kg", "/metric/bone_mass", 2, bc.boneMassKg?.day ?? null),
        item("body_water", "Body water", bc.bodyWaterPct?.value ?? null, "%", "/metric/body_water", 1, bc.bodyWaterPct?.day ?? null),
      ],
    },
    {
      key: "vitals",
      label: "Vitals & Nutrition",
      description: "Oxygenation, respiration, temperatures, glucose, and macros.",
      items: [
        item("spo2", "Blood oxygen (SpO2)", dmLatest("spo2Pct")?.value ?? null, "%", "/metric/spo2", 1, dmLatest("spo2Pct")?.day ?? null),
        item("resp", "Respiratory rate", dmLatest("respBpm")?.value ?? null, "br/min", "/metric/resp", 1, dmLatest("respBpm")?.day ?? null),
        item("skin", "Skin temperature dev", dmLatest("nightlyTempC")?.value ?? null, "°C", "/metric/skin", 2, dmLatest("nightlyTempC")?.day ?? null),
        dvItem("core_temp", "Core temperature", "°C", 2),
        dvItem("glucose", "Blood glucose", "mg/dL", 0),
        item("chol_hdl", "Chol / HDL ratio", ckm.organs[0].value, "ratio", "/health/healthspan", 2, latestLab ? `${ckm.organs[0].status} · ${latestLab.day}` : null, ckmTone(ckm.organs[0].status)),
        item("egfr", "eGFR (kidney)", ckm.organs[1].value, "mL/min", "/health/healthspan", 0, latestLab ? `${ckm.organs[1].status} · ${latestLab.day}` : null, ckmTone(ckm.organs[1].status)),
        item("homa_ir", "HOMA-IR", ckm.organs[2].value, "index", "/health/healthspan", 2, latestLab ? `${ckm.organs[2].status} · ${latestLab.day}` : null, ckmTone(ckm.organs[2].status)),
        dvItem("water", "Water intake", "ml", 0),
        dvItem("calories_in", "Calories in", "kcal", 0),
        dvItem("protein", "Protein", "g", 0),
        dvItem("carbs", "Carbs", "g", 0),
        dvItem("fat", "Fat", "g", 0),
      ],
    },
  ];

  const all = groups.flatMap((g) => g.items);
  return {
    day,
    totalCount: all.length,
    withDataCount: all.filter((i) => i.hasData).length,
    groups,
  };
}
