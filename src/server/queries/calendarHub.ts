// Intervals.icu-style Calendar Hub server query: merges training_plans, planned_workouts,
// overlay-aware actual exercises, daily recovery/sleep/strain, weekly_goals, injuries, and saved_reports.
import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { STRENGTH_TYPES } from "@/core/algorithms/healthspan";
import { toStrainScale } from "@/core/scoring/strain";
import { handleValidatePlan } from "../agent/plans";
import { injuries, plannedWorkouts, savedReports, trainingPlans } from "../db/schema";
import { addDays } from "../time";
import { exercisesBetween, loadDays, todayOf, type ExerciseRow, type QueryCtx } from "./common";
import { getGoals, type GoalsVM } from "./goals";

export type PlannedStepVM = {
  kind: "warmup" | "work" | "recovery" | "cooldown";
  durationSec?: number;
  distanceM?: number;
  repeat?: number;
  targetType?: string;
  targetLow?: number;
  targetHigh?: number;
  gateCondition?: { hrBelow?: number; maxExtraSec?: number };
  label?: string;
};

export type CalendarActivityVM = {
  id: string;
  day: string;
  name: string;
  type: string;
  durationMin: number;
  distanceKm: number | null;
  strain: number | null;
};

export type CalendarPlannedState = "completed" | "partial" | "skipped" | "planned";

export type CalendarPlannedItemVM = {
  id: string;
  planId: string | null;
  day: string;
  window: "morning" | "midday" | "evening" | "any";
  type: string;
  title: string;
  priority: "key" | "support" | "optional";
  status: "planned" | "completed" | "skipped";
  state: CalendarPlannedState;
  targetDurationMin: number | null;
  targetDistanceKm: number | null;
  targetStrainMin: number | null;
  targetStrainMax: number | null;
  expectedRecoveryHours: number | null;
  fuelingNotes: string | null;
  steps: PlannedStepVM[];
  linkedActivity: CalendarActivityVM | null;
  durationDeltaMin: number | null;
};

export type CalendarDayVM = {
  day: string;
  inMonth: boolean;
  isToday: boolean;
  recovery: number | null;
  recoveryBand: "green" | "yellow" | "red" | null;
  sleepHours: number | null;
  strain: number | null;
  items: CalendarPlannedItemVM[];
  extraActivities: CalendarActivityVM[];
};

export type CalendarReportVM = {
  id: string;
  kind: string;
  title: string;
  periodStart: string;
  periodEnd: string;
  markdown: string;
  structuredSummary: Record<string, unknown>;
};

export type CalendarWeekSummaryVM = {
  plannedMin: number;
  actualMin: number;
  plannedKm: number;
  actualKm: number;
  weeklyStrain: number;
  z13Min: number;
  z45Min: number;
  strengthMin: number;
  avgRecovery: number | null;
  avgSleepHours: number | null;
};

export type CalendarWeekVM = {
  weekStart: string;
  weekEnd: string;
  phaseName: string | null;
  phaseFocus: string | null;
  days: CalendarDayVM[];
  summary: CalendarWeekSummaryVM;
  reports: CalendarReportVM[];
};

export type CalendarPlanSummaryVM = {
  id: string;
  name: string;
  goal: string;
  startDay: string;
  endDay: string;
  status: string;
  phases: { name: string; startDay: string; endDay: string; focus?: string }[];
};

export type CalendarInjuryVM = {
  id: string;
  area: string;
  severity: number;
  status: string;
  loadRestrictions: string[];
};

export type CalendarHubVM = {
  month: string; // YYYY-MM
  gridStart: string;
  gridEnd: string;
  today: string;
  timeZone: string;
  plans: CalendarPlanSummaryVM[];
  selectedPlan: CalendarPlanSummaryVM | null;
  activeInjuries: CalendarInjuryVM[];
  validation: {
    valid: boolean;
    projectedAcwr: number | null;
    projected7dStrain: number;
    errors: { code: string; message: string }[];
    warnings: { code: string; message: string }[];
  } | null;
  targets: GoalsVM["targets"];
  weeks: CalendarWeekVM[];
};

function mondayOnOrBefore(day: string): string {
  const dt = new Date(`${day}T12:00:00Z`);
  const dow = (dt.getUTCDay() + 6) % 7; // Mon=0..Sun=6
  return addDays(day, -dow);
}

function sundayOnOrAfter(day: string): string {
  const dt = new Date(`${day}T12:00:00Z`);
  const dow = (dt.getUTCDay() + 6) % 7;
  return addDays(day, 6 - dow);
}

function monthBounds(month: string): { first: string; last: string } {
  const [y, m] = month.split("-").map(Number);
  const first = `${y}-${String(m).padStart(2, "0")}-01`;
  const lastDate = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = `${y}-${String(m).padStart(2, "0")}-${String(lastDate).padStart(2, "0")}`;
  return { first, last };
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round1 = (v: number) => Math.round(v * 10) / 10;

export async function getCalendarHub(
  ctx: QueryCtx,
  opts: { month?: string; planId?: string | null } = {},
): Promise<CalendarHubVM> {
  const today = todayOf(ctx);
  const month = opts.month && /^\d{4}-\d{2}$/.test(opts.month) ? opts.month : today.slice(0, 7);
  const { first, last } = monthBounds(month);
  const gridStart = mondayOnOrBefore(first);
  const gridEnd = sundayOnOrAfter(last);

  const [planRows, pwRows, exRows, dayRows, goals, injuryRows, reportRows] = await Promise.all([
    ctx.db.select().from(trainingPlans).where(eq(trainingPlans.userId, ctx.userId)).orderBy(desc(trainingPlans.startDay)),
    ctx.db
      .select()
      .from(plannedWorkouts)
      .where(and(eq(plannedWorkouts.userId, ctx.userId), gte(plannedWorkouts.day, gridStart), lte(plannedWorkouts.day, gridEnd)))
      .orderBy(asc(plannedWorkouts.day)),
    exercisesBetween(ctx, gridStart, gridEnd),
    loadDays(ctx, gridStart, gridEnd),
    getGoals(ctx),
    ctx.db.select().from(injuries).where(and(eq(injuries.userId, ctx.userId), eq(injuries.status, "active"))).orderBy(desc(injuries.severity)),
    ctx.db
      .select()
      .from(savedReports)
      .where(and(eq(savedReports.userId, ctx.userId), gte(savedReports.periodEnd, gridStart), lte(savedReports.periodStart, gridEnd)))
      .orderBy(desc(savedReports.periodEnd)),
  ]);

  const plans: CalendarPlanSummaryVM[] = planRows.map((p) => ({
    id: p.id,
    name: p.name,
    goal: p.goal,
    startDay: p.startDay,
    endDay: p.endDay,
    status: p.status,
    phases: (p.phases ?? []) as CalendarPlanSummaryVM["phases"],
  }));

  const selectedPlan =
    opts.planId === "all"
      ? null
      : (plans.find((p) => p.id === opts.planId) ?? plans.find((p) => p.status === "active") ?? plans[0] ?? null);

  let validation: CalendarHubVM["validation"] = null;
  if (selectedPlan) {
    try {
      const v = await handleValidatePlan({ planId: selectedPlan.id, horizonDays: 14 }, ctx);
      validation = {
        valid: v.valid,
        projectedAcwr: v.projectedAcwr,
        projected7dStrain: v.projected7dStrain,
        errors: v.errors.map((e) => ({ code: e.code, message: e.message })),
        warnings: v.warnings.map((w) => ({ code: w.code, message: w.message })),
      };
    } catch {
      validation = null;
    }
  }

  // Index actual activities with computed strain
  const actById = new Map<string, CalendarActivityVM>();
  const actsByDay = new Map<string, CalendarActivityVM[]>();
  const toActVM = (e: ExerciseRow): CalendarActivityVM => {
    const sc = dayRows.get(e.day)?.activities.find((a) => a.id === e.id);
    const strain = sc?.effort != null ? round1(toStrainScale(sc.effort)) : null;
    return {
      id: e.id,
      day: e.day,
      name: e.name ?? e.type,
      type: e.type,
      durationMin: Math.round((e.endTs - e.startTs) / 60),
      distanceKm: e.distanceM == null ? null : Math.round((e.distanceM / 1000) * 100) / 100,
      strain,
    };
  };
  for (const e of exRows) {
    const vm = toActVM(e);
    actById.set(vm.id, vm);
    const list = actsByDay.get(vm.day) ?? [];
    list.push(vm);
    actsByDay.set(vm.day, list);
  }

  // Filter planned workouts when a specific plan is chosen
  const visiblePw = opts.planId && opts.planId !== "all" ? pwRows.filter((w) => w.planId === opts.planId || w.planId === null) : pwRows;
  const linkedIds = new Set<string>();
  const pwByDay = new Map<string, CalendarPlannedItemVM[]>();
  for (const w of visiblePw) {
    const linked = w.linkedActivityId ? (actById.get(w.linkedActivityId) ?? null) : null;
    if (linked) linkedIds.add(linked.id);
    const durDelta = linked && w.targetDurationMin != null ? linked.durationMin - w.targetDurationMin : null;
    let state: CalendarPlannedState = "planned";
    if (w.status === "skipped") state = "skipped";
    else if (w.status === "completed" || linked) {
      state = linked && w.targetDurationMin != null && linked.durationMin < w.targetDurationMin * 0.7 ? "partial" : "completed";
    } else if (w.day < today) state = "skipped";

    const item: CalendarPlannedItemVM = {
      id: w.id,
      planId: w.planId,
      day: w.day,
      window: w.window,
      type: w.type,
      title: w.title,
      priority: w.priority,
      status: w.status,
      state,
      targetDurationMin: w.targetDurationMin,
      targetDistanceKm: w.targetDistanceKm,
      targetStrainMin: w.targetStrainMin,
      targetStrainMax: w.targetStrainMax,
      expectedRecoveryHours: w.expectedRecoveryHours,
      fuelingNotes: w.fuelingNotes,
      steps: (w.steps ?? []) as PlannedStepVM[],
      linkedActivity: linked,
      durationDeltaMin: durDelta,
    };
    const list = pwByDay.get(w.day) ?? [];
    list.push(item);
    pwByDay.set(w.day, list);
  }

  // Build Monday–Sunday weeks
  const weeks: CalendarWeekVM[] = [];
  for (let ws = gridStart; ws <= gridEnd; ws = addDays(ws, 7)) {
    const we = addDays(ws, 6);
    const phase = selectedPlan?.phases.find((ph) => ph.startDay <= we && ph.endDay >= ws) ?? null;
    const days: CalendarDayVM[] = [];
    let plannedMin = 0;
    let actualMin = 0;
    let plannedKm = 0;
    let actualKm = 0;
    let weeklyStrain = 0;
    let z13Min = 0;
    let z45Min = 0;
    let strengthMin = 0;
    const recVals: number[] = [];
    const sleepVals: number[] = [];

    for (let i = 0; i < 7; i++) {
      const d = addDays(ws, i);
      const row = dayRows.get(d);
      const recVal = row?.recovery?.value != null ? Math.round(row.recovery.value) : null;
      const recBand = recVal != null ? (recVal >= 67 ? "green" : recVal >= 34 ? "yellow" : "red") : null;
      const sleepH = row?.sleep?.main ? round1(row.sleep.main.asleepMin / 60) : null;
      const strainVal = row?.s1?.effort != null ? round1(toStrainScale(row.s1.effort)) : null;

      if (recVal != null) recVals.push(recVal);
      if (sleepH != null) sleepVals.push(sleepH);
      if (strainVal != null) weeklyStrain += strainVal;
      if (row?.s1?.zoneSeconds?.length === 5) {
        const z = row.s1.zoneSeconds;
        z13Min += (z[0] + z[1] + z[2]) / 60;
        z45Min += (z[3] + z[4]) / 60;
      }

      const items = pwByDay.get(d) ?? [];
      for (const it of items) {
        plannedMin += it.targetDurationMin ?? 0;
        plannedKm += it.targetDistanceKm ?? 0;
      }
      const dayActs = actsByDay.get(d) ?? [];
      for (const a of dayActs) {
        actualMin += a.durationMin;
        actualKm += a.distanceKm ?? 0;
        if (STRENGTH_TYPES.test(a.type)) strengthMin += a.durationMin;
      }
      const extraActivities = dayActs.filter((a) => !linkedIds.has(a.id));

      days.push({
        day: d,
        inMonth: d.slice(0, 7) === month,
        isToday: d === today,
        recovery: recVal,
        recoveryBand: recBand,
        sleepHours: sleepH,
        strain: strainVal,
        items,
        extraActivities,
      });
    }

    const weekReports: CalendarReportVM[] = reportRows
      .filter((r) => r.periodStart <= we && r.periodEnd >= ws)
      .map((r) => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        periodStart: r.periodStart,
        periodEnd: r.periodEnd,
        markdown: r.markdown,
        structuredSummary: (r.structuredSummary ?? {}) as Record<string, unknown>,
      }));

    weeks.push({
      weekStart: ws,
      weekEnd: we,
      phaseName: phase?.name ?? null,
      phaseFocus: phase?.focus ?? null,
      days,
      summary: {
        plannedMin: Math.round(plannedMin),
        actualMin: Math.round(actualMin),
        plannedKm: round1(plannedKm),
        actualKm: round1(actualKm),
        weeklyStrain: round1(weeklyStrain),
        z13Min: Math.round(z13Min),
        z45Min: Math.round(z45Min),
        strengthMin: Math.round(strengthMin),
        avgRecovery: recVals.length ? Math.round(avg(recVals)!) : null,
        avgSleepHours: sleepVals.length ? round1(avg(sleepVals)!) : null,
      },
      reports: weekReports,
    });
  }

  return {
    month,
    gridStart,
    gridEnd,
    today,
    timeZone: ctx.timeZone,
    plans,
    selectedPlan,
    activeInjuries: injuryRows.map((j) => ({
      id: j.id,
      area: j.area,
      severity: j.severity,
      status: j.status,
      loadRestrictions: j.loadRestrictions ?? [],
    })),
    validation,
    targets: goals.targets,
    weeks,
  };
}
