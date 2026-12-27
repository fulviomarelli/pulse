// Unified agent tool dispatcher bound to one authenticated user's QueryCtx.
// Delegates to modular handlers in ./plans, ./analysis, ./hygiene, and ./profileAndLogs.
import { gunzipSync } from "node:zlib";
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { z } from "zod";
import { CYCLE_SYMPTOMS, MEALS, MOODS, SYMPTOMS, VALENCES } from "@/lib/log";
import { deleteMemory, listActiveMemories, MEMORY_CATEGORIES, putMemory } from "../coach/memory";
import { dayDigest, num } from "../coach/tools";
import {
  bloodPressureReadings,
  bodyCompositionReadings,
  dailyMetrics,
  exerciseTelemetry,
  journalEntries,
  journalNotes,
  journalTags,
  loggedEntries,
  weeklyGoals,
} from "../db/schema";
import { logFor } from "../logging";
import { classifyBloodPressure, getBloodPressureRange, getBloodPressureSummary, getBodyCompositionLatest } from "../queries/bloodPressure";
import { dayStartOf, firstDay, todayOf, type QueryCtx } from "../queries/common";
import { getGoals } from "../queries/goals";
import { getFitness, getHealthHub, getMonitor } from "../queries/health";
import { getJournalInsights } from "../queries/journal";
import { DETAIL_KEYS, getMetricDetail, type DetailKey } from "../queries/metric";
import { getNutrition } from "../queries/nutrition";
import { getReport } from "../queries/reports";
import { getMore } from "../queries/settings";
import { addDays, fromWall, localDay } from "../time";
import { syncAndWait } from "../worker";
import {
  handleAnalyzeIntervals,
  handleCompareActivities,
  handleGetActivitiesEnhanced,
  handleGetActivityEnhanced,
  handleGetIntradayBiometricsEnhanced,
  handleGetTrendEnhanced,
} from "./analysis";
import {
  handleDeleteLabResult,
  handleGetCkmProfile,
  handleListLabResults,
  handleLogLabResult,
  handleSimulateHealthAge,
} from "./ckmAndWhatIf";
import { AgentToolError, parseArgs, round, withIdempotency } from "./common";
import {
  handleAuditDataQuality,
  handleCreateManualActivity,
  handleDeduplicateActivities,
  handleFlagDataPoint,
  handleListMutations,
  handleRevertMutation,
  handleSetActivityHidden,
  handleUpdateActivityOverride,
} from "./hygiene";
import {
  handleCreatePlan,
  handleDeletePlan,
  handleDeletePlannedWorkout,
  handleExportWorkout,
  handleGetPlan,
  handleGetPlannedWorkouts,
  handleLinkActivityToPlan,
  handleListPlans,
  handleUpdatePlan,
  handleUpsertPlannedWorkouts,
  handleValidatePlan,
} from "./plans";
import {
  handleDeleteJournalEntry,
  handleDeleteLoggedEntry,
  handleGetSavedReport,
  handleGetSleepEnhanced,
  handleGetSyncStatusEnhanced,
  handleListInjuries,
  handleListLoggedEntries,
  handleListReports,
  handleSaveReport,
  handleUpdateProfileTrainingParams,
  handleUpsertInjury,
  handleUpsertJournalEntry,
} from "./profileAndLogs";

export { AgentToolError };

// SAFETY: Zod validates non-empty literal tuple keys at runtime before enum dispatch.
const keys = <T extends readonly (readonly [string, ...unknown[]])[]>(list: T) =>
  list.map((x) => x[0]) as unknown as [T[number][0], ...T[number][0][]];

const DayOpt = z.iso.date().optional();
const AtOpt = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).optional();

async function resolveDay(ctx: QueryCtx, day?: string): Promise<string> {
  const today = todayOf(ctx);
  if (!day || day > today) return today;
  const first = await firstDay(ctx);
  return first && day < first ? first : day;
}

function parseJsonGz<T>(buf: Buffer | null): T | null {
  if (!buf) return null;
  try {
    return JSON.parse(gunzipSync(buf).toString("utf8")) as T;
  } catch {
    return null;
  }
}

function downsample<T>(items: T[] | null, maxPoints: number): T[] | null {
  if (!items || maxPoints <= 0) return null;
  if (items.length <= maxPoints) return items;
  if (maxPoints === 1) return [items[0]];
  const out: T[] = [];
  for (let i = 0; i < maxPoints; i++) out.push(items[Math.round((i * (items.length - 1)) / (maxPoints - 1))]);
  return out;
}

const RANGE_TO_DAYS = { "7d": 7, "14d": 14, "30d": 30, "90d": 90, "6m": 182, "1y": 365 } as const;

export const AGENT_TOOL_NAMES = [
  // Core read & analysis
  "get_profile",
  "get_day",
  "get_sleep",
  "get_health",
  "get_trend",
  "get_metric_detail",
  "get_activities",
  "get_activity",
  "get_activity_telemetry",
  "analyze_intervals",
  "compare_activities",
  "get_blood_pressure",
  "get_body_composition",
  "get_intraday_biometrics",
  "get_nutrition",
  "get_goals",
  "get_journal_impacts",
  "get_journal_entries",
  "get_report",
  "get_sync_status",
  // Pillar 1: Plans & structured workouts
  "create_plan",
  "update_plan",
  "get_plan",
  "list_plans",
  "delete_plan",
  "upsert_planned_workouts",
  "get_planned_workouts",
  "delete_planned_workout",
  "link_activity_to_plan",
  "validate_plan",
  "export_workout",
  // Pillar 3: Data hygiene & audit
  "audit_data_quality",
  "deduplicate_activities",
  "merge_activities",
  "update_activity_override",
  "hide_activity",
  "restore_activity",
  "flag_data_point",
  "list_mutations",
  "revert_mutation",
  "create_manual_activity",
  // Pillar 4: Profile, journal, injuries, reports, logs
  "update_profile_training_params",
  "log_journal_entry",
  "update_journal_entry",
  "delete_journal_entry",
  "upsert_injury",
  "list_injuries",
  "save_report",
  "list_reports",
  "get_saved_report",
  "list_logged_entries",
  "delete_logged_entry",
  // Memories
  "list_memories",
  "save_memory",
  "delete_memory",
  // Direct writes & sync
  "log_blood_pressure",
  "log_water",
  "log_food",
  "log_weight",
  "log_mood",
  "log_symptoms",
  "update_goals",
  "trigger_sync",
] as const;

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];

export async function dispatchAgentTool(tool: string, rawArgs: unknown, ctx: QueryCtx): Promise<unknown> {
  switch (tool) {
    // ── Core reads ───────────────────────────────────────────────────────────
    case "get_profile": {
      const p = ctx.profile;
      const today = todayOf(ctx);
      const age = Math.floor((Date.parse(today) - Date.parse(p.birthDate)) / (365.2425 * 86_400_000));
      return {
        age,
        sex: p.sex,
        maxHr: p.maxHr,
        maxHrSource: p.maxHrSource,
        lthr: p.lthr ?? null,
        hrZoneMethod: p.hrZoneMethod ?? "hrr",
        rhrBaselinePolicy: p.rhrBaselinePolicy ?? "rolling_30d",
        manualRhr: p.manualRhr ?? null,
        heightCm: p.heightCm,
        timeZone: ctx.timeZone,
        bpGuideline: p.bpGuideline,
        excludeTaggedDays: p.excludeTaggedDays,
        customHrZones: p.customHrZones,
        firstDayWithData: await firstDay(ctx),
        today,
        weekAgo: addDays(today, -7),
      };
    }

    case "get_day": {
      const { day } = parseArgs(z.object({ day: DayOpt }), rawArgs);
      return dayDigest(ctx, await resolveDay(ctx, day));
    }

    case "get_sleep":
      return handleGetSleepEnhanced(rawArgs, ctx);

    case "get_health": {
      const { day } = parseArgs(z.object({ day: DayOpt }), rawArgs);
      const d = await resolveDay(ctx, day);
      const dated = { ...ctx, now: Math.min(ctx.now, dayStartOf(ctx, addDays(d, 1)) - 1) };
      const [mon, hub, fit] = await Promise.all([getMonitor(d, dated), getHealthHub(dated), getFitness(dated)]);
      return {
        day: d,
        asOf: hub.day,
        trainingLoad: fit.trainingLoad,
        vitals: mon.vitals.map((v) => ({ vital: v.label, unit: v.unit, ...num(v.metric, 1), status: v.status, range: v.range })),
        bloodPressure: mon.bloodPressure?.latest
          ? {
              systolic: mon.bloodPressure.latest.systolic,
              diastolic: mon.bloodPressure.latest.diastolic,
              pulseBpm: mon.bloodPressure.latest.pulseBpm,
              day: mon.bloodPressure.latest.day,
              time: mon.bloodPressure.latest.time,
              category: mon.bloodPressure.latest.category.label,
              avg7d: mon.bloodPressure.avg7d,
              avg30d: mon.bloodPressure.avg30d,
            }
          : null,
        illness: mon.illness,
        pulseAge: {
          value: hub.healthspan.value ? { years: round(hub.healthspan.value.pulseAge, 1), vsActualAge: round(hub.healthspan.value.deltaYears, 1) } : null,
          reason: hub.healthspan.reason,
          provisional: hub.healthspan.provisional,
        },
        vo2max: {
          value: hub.fitness.value ? { vo2max: round(hub.fitness.value.vo2max, 1), category: hub.fitness.value.category } : null,
          reason: hub.fitness.reason,
          provisional: hub.fitness.provisional,
        },
        trainingLoadRatio: hub.fitness.value?.acwr ?? null,
        hrvStatus: fit.analytics?.hrvStatus ?? null,
        trainingReadiness: fit.analytics?.trainingReadiness ?? null,
        trainingStatus: fit.analytics?.trainingStatus ?? null,
      };
    }

    case "get_trend":
      return handleGetTrendEnhanced(rawArgs, ctx);

    case "get_metric_detail": {
      const { key, range, day } = parseArgs(
        z.object({
          // SAFETY: DETAIL_KEYS is a non-empty readonly DetailKey tuple.
          key: z.enum(DETAIL_KEYS as unknown as [DetailKey, ...DetailKey[]]),
          range: z.enum(["7d", "14d", "30d", "90d", "6m", "1y"]).default("30d"),
          day: DayOpt,
        }),
        rawArgs,
      );
      const d = await resolveDay(ctx, day);
      const vm = await getMetricDetail(key, d, ctx);
      return {
        key: vm.key,
        label: vm.label,
        unit: vm.unit ?? null,
        group: vm.group,
        about: vm.about,
        source: vm.source,
        day: d,
        range,
        value: vm.value,
        valueDay: vm.valueDay,
        ranges: vm.ranges,
        points: vm.history.value ? vm.history.value.slice(-RANGE_TO_DAYS[range]) : [],
      };
    }

    case "get_activities":
      return handleGetActivitiesEnhanced(rawArgs, ctx);

    case "get_activity":
      return handleGetActivityEnhanced(rawArgs, ctx);

    case "analyze_intervals":
      return handleAnalyzeIntervals(rawArgs, ctx);

    case "compare_activities":
      return handleCompareActivities(rawArgs, ctx);

    case "get_activity_telemetry": {
      const { id, includeSeries, maxPoints } = parseArgs(
        z.object({
          id: z.string().min(1).max(150),
          includeSeries: z.boolean().default(true),
          maxPoints: z.number().int().min(10).max(1000).default(200),
        }),
        rawArgs,
      );
      const [row] = await ctx.db
        .select()
        .from(exerciseTelemetry)
        .where(and(eq(exerciseTelemetry.userId, ctx.userId), eq(exerciseTelemetry.exerciseId, id)));
      if (!row) return { telemetry: null, reason: "no_data" as const };
      const route = parseJsonGz<unknown[]>(row.routeGz);
      const power = parseJsonGz<unknown[]>(row.powerGz);
      const speed = parseJsonGz<unknown[]>(row.speedGz);
      const cadence = parseJsonGz<unknown[]>(row.cadenceGz);
      return {
        telemetry: {
          exerciseId: row.exerciseId,
          avgPowerW: row.avgPowerW,
          maxPowerW: row.maxPowerW,
          avgSpeedMps: row.avgSpeedMps,
          avgCadence: row.avgCadence,
          laps: row.lapsJson ?? null,
          counts: { route: route?.length ?? 0, power: power?.length ?? 0, speed: speed?.length ?? 0, cadence: cadence?.length ?? 0 },
          ...(includeSeries && {
            route: downsample(route, maxPoints),
            power: downsample(power, maxPoints),
            speed: downsample(speed, maxPoints),
            cadence: downsample(cadence, maxPoints),
          }),
          updatedAt: row.updatedAt,
        },
        reason: null,
      };
    }

    case "get_blood_pressure": {
      const { day, from, to } = parseArgs(z.object({ day: DayOpt, from: DayOpt, to: DayOpt }), rawArgs);
      if (from || to) {
        const end = await resolveDay(ctx, to ?? day);
        const start = from ?? addDays(end, -29);
        const rows = await getBloodPressureRange(start, end, ctx);
        return {
          from: start,
          to: end,
          guideline: ctx.profile.bpGuideline,
          count: rows.length,
          readings: rows.map((r) => ({
            id: r.id,
            day: r.day,
            measuredAt: r.measuredAt,
            systolic: r.systolic,
            diastolic: r.diastolic,
            pulseBpm: r.pulseBpm,
            position: r.position,
            arm: r.arm,
            notes: r.notes,
            source: r.source,
            category: classifyBloodPressure(r.systolic, r.diastolic, ctx.profile.bpGuideline),
          })),
        };
      }
      return getBloodPressureSummary(await resolveDay(ctx, day), ctx);
    }

    case "get_body_composition": {
      const { day, limit } = parseArgs(z.object({ day: DayOpt, limit: z.number().int().min(1).max(100).default(30) }), rawArgs);
      const d = await resolveDay(ctx, day);
      const [latest, readings, weightRows] = await Promise.all([
        getBodyCompositionLatest(d, ctx),
        ctx.db
          .select()
          .from(bodyCompositionReadings)
          .where(and(eq(bodyCompositionReadings.userId, ctx.userId), lte(bodyCompositionReadings.day, d)))
          .orderBy(desc(bodyCompositionReadings.measuredAt))
          .limit(limit),
        ctx.db
          .select({ day: dailyMetrics.day, weightKg: dailyMetrics.weightKg, bodyFatPct: dailyMetrics.bodyFatPct })
          .from(dailyMetrics)
          .where(and(eq(dailyMetrics.userId, ctx.userId), lte(dailyMetrics.day, d)))
          .orderBy(desc(dailyMetrics.day))
          .limit(limit),
      ]);
      return {
        asOf: d,
        latest,
        readings: readings.map((r) => ({ id: r.id, day: r.day, measuredAt: r.measuredAt, leanMassKg: r.leanMassKg, boneMassKg: r.boneMassKg, bodyWaterPct: r.bodyWaterPct, source: r.source })),
        weightHistory: weightRows.filter((w) => w.weightKg !== null || w.bodyFatPct !== null),
      };
    }

    case "get_intraday_biometrics":
      return handleGetIntradayBiometricsEnhanced(rawArgs, ctx);

    case "get_nutrition": {
      const { day } = parseArgs(z.object({ day: DayOpt }), rawArgs);
      return getNutrition(ctx, await resolveDay(ctx, day));
    }

    case "get_goals":
      return getGoals(ctx);

    case "get_journal_impacts": {
      const { outcome } = parseArgs(z.object({ outcome: z.enum(["recovery", "hrv", "sleep"]).default("recovery") }), rawArgs);
      const j = await getJournalInsights(outcome, ctx);
      return {
        outcome,
        unit: j.unit,
        effects: j.items.map((i) => ({ key: i.key, behaviour: i.label, effect: i.effect, confidenceInterval: i.ci ?? null, delta: round(i.delta, 1), withAvg: i.avgWith, withoutAvg: i.avgWithout, yesDays: i.yes, noDays: i.no })),
        needsMoreData: j.needsMore.map((n) => ({ behaviour: n.label, yesDays: n.yes, noDays: n.no })),
      };
    }

    case "get_journal_entries": {
      const { from, to } = parseArgs(z.object({ from: DayOpt, to: DayOpt }), rawArgs);
      const end = await resolveDay(ctx, to);
      const start = from ?? addDays(end, -13);
      const [entries, notes, tags] = await Promise.all([
        ctx.db.select().from(journalEntries).where(and(eq(journalEntries.userId, ctx.userId), gte(journalEntries.day, start), lte(journalEntries.day, end))),
        ctx.db.select().from(journalNotes).where(and(eq(journalNotes.userId, ctx.userId), gte(journalNotes.day, start), lte(journalNotes.day, end))),
        ctx.db.select().from(journalTags).where(eq(journalTags.userId, ctx.userId)),
      ]);
      const labels = new Map(tags.map((t) => [t.tag, t.label]));
      return {
        from: start,
        to: end,
        entries: entries.map((e) => ({ day: e.day, tag: e.tag, label: labels.get(e.tag) ?? e.tag, value: e.value, detail: e.detail })),
        notes: notes.map((n) => ({ day: n.day, text: n.text })),
      };
    }

    case "get_report": {
      const { kind } = parseArgs(z.object({ kind: z.enum(["week", "month"]).default("week") }), rawArgs);
      const more = await getMore(ctx);
      const latest = kind === "week" ? more.latestWeek : more.latestMonth;
      const r = latest && (await getReport(latest.period, ctx));
      if (!r) return { report: null, reason: "no_data" as const };
      return {
        period: r.period,
        start: r.start,
        end: r.end,
        partial: r.partial,
        scores: r.dials.map((d) => ({ score: d.label, ...num(d.metric, 1), changeVsPrevious: d.delta })),
        averages: r.averages.map((a) => ({ label: a.label, unit: a.unit ?? null, ...num(a.metric, 1) })),
        trainingBalance: r.trainingBalance.value?.line ?? null,
        bestWorst: r.bestWorst,
        summary: r.insight,
      };
    }

    case "get_sync_status":
      return handleGetSyncStatusEnhanced(rawArgs, ctx);

    // ── Pillar 1: Plans & structured workouts ────────────────────────────────
    case "create_plan":
      return handleCreatePlan(rawArgs, ctx);
    case "update_plan":
      return handleUpdatePlan(rawArgs, ctx);
    case "get_plan":
      return handleGetPlan(rawArgs, ctx);
    case "list_plans":
      return handleListPlans(rawArgs, ctx);
    case "delete_plan":
      return handleDeletePlan(rawArgs, ctx);
    case "upsert_planned_workouts":
      return handleUpsertPlannedWorkouts(rawArgs, ctx);
    case "get_planned_workouts":
      return handleGetPlannedWorkouts(rawArgs, ctx);
    case "delete_planned_workout":
      return handleDeletePlannedWorkout(rawArgs, ctx);
    case "link_activity_to_plan":
      return handleLinkActivityToPlan(rawArgs, ctx);
    case "validate_plan":
      return handleValidatePlan(rawArgs, ctx);
    case "export_workout":
      return handleExportWorkout(rawArgs, ctx);

    // ── Pillar 3: Data hygiene & audit ───────────────────────────────────────
    case "audit_data_quality":
      return handleAuditDataQuality(rawArgs, ctx);
    case "deduplicate_activities":
    case "merge_activities":
      return handleDeduplicateActivities(rawArgs, ctx);
    case "update_activity_override":
      return handleUpdateActivityOverride(rawArgs, ctx);
    case "hide_activity":
      return handleSetActivityHidden(rawArgs, ctx, true);
    case "restore_activity":
      return handleSetActivityHidden(rawArgs, ctx, false);
    case "flag_data_point":
      return handleFlagDataPoint(rawArgs, ctx);
    case "list_mutations":
      return handleListMutations(rawArgs, ctx);
    case "revert_mutation":
      return handleRevertMutation(rawArgs, ctx);
    case "create_manual_activity":
      return handleCreateManualActivity(rawArgs, ctx);

    // ── Pillar 4: Profile, journal, injuries, reports, logs ──────────────────
    case "update_profile_training_params":
      return handleUpdateProfileTrainingParams(rawArgs, ctx);
    case "log_journal_entry":
    case "update_journal_entry":
      return handleUpsertJournalEntry(rawArgs, ctx);
    case "delete_journal_entry":
      return handleDeleteJournalEntry(rawArgs, ctx);
    case "upsert_injury":
      return handleUpsertInjury(rawArgs, ctx);
    case "list_injuries":
      return handleListInjuries(rawArgs, ctx);
    case "save_report":
      return handleSaveReport(rawArgs, ctx);
    case "list_reports":
      return handleListReports(rawArgs, ctx);
    case "get_saved_report":
      return handleGetSavedReport(rawArgs, ctx);
    case "list_logged_entries":
      return handleListLoggedEntries(rawArgs, ctx);
    case "delete_logged_entry":
      return handleDeleteLoggedEntry(rawArgs, ctx);

    // ── Memories ─────────────────────────────────────────────────────────────
    case "list_memories": {
      const rows = await listActiveMemories(ctx.db, ctx.userId, todayOf(ctx));
      return { memories: rows.map((m) => ({ id: m.id, text: m.text, category: m.category, sourceDay: m.sourceDay, expiresDay: m.expiresDay, updatedAt: m.updatedAt })) };
    }
    case "save_memory": {
      const input = parseArgs(
        z.object({
          text: z.string().trim().min(3).max(240),
          category: z.enum(MEMORY_CATEGORIES).default("other"),
          expiresDay: z.iso.date().nullable().optional(),
          supersedesId: z.string().min(1).max(100).nullable().optional(),
          idempotencyKey: z.string().max(120).optional(),
        }),
        rawArgs,
      );
      return withIdempotency(ctx, "save_memory", input.idempotencyKey, async () => {
        const row = await putMemory(ctx.db, ctx.userId, {
          text: input.text,
          category: input.category,
          sourceDay: todayOf(ctx),
          expiresDay: input.expiresDay ?? null,
          supersedesId: input.supersedesId ?? null,
        });
        return { memory: { id: row.id, text: row.text, category: row.category, sourceDay: row.sourceDay, expiresDay: row.expiresDay, updatedAt: row.updatedAt } };
      });
    }
    case "delete_memory": {
      const { id } = parseArgs(z.object({ id: z.string().min(1).max(100) }), rawArgs);
      return { deleted: await deleteMemory(ctx.db, ctx.userId, id) };
    }

    // ── Direct writes & sync ─────────────────────────────────────────────────
    case "log_blood_pressure": {
      const input = parseArgs(
        z.object({
          systolic: z.number().int().min(40).max(300),
          diastolic: z.number().int().min(20).max(200),
          pulseBpm: z.number().int().min(20).max(250).nullable().optional(),
          position: z.string().max(40).nullable().optional(),
          arm: z.string().max(40).nullable().optional(),
          notes: z.string().max(500).nullable().optional(),
          at: AtOpt,
          idempotencyKey: z.string().max(120).optional(),
        }),
        rawArgs,
      );
      if (input.systolic <= input.diastolic) throw new AgentToolError("Systolic must be higher than diastolic.", 400, "VALIDATION_ERROR");
      return withIdempotency(ctx, "log_blood_pressure", input.idempotencyKey, async () => {
        const nowS = Math.floor(Date.now() / 1000);
        const measuredAt = input.at ? fromWall(input.at, ctx.timeZone) : nowS;
        const day = localDay(measuredAt, ctx.timeZone);
        const ins = await ctx.db
          .insert(bloodPressureReadings)
          .values({
            userId: ctx.userId,
            measuredAt,
            day,
            systolic: input.systolic,
            diastolic: input.diastolic,
            pulseBpm: input.pulseBpm ?? null,
            position: input.position?.trim() || null,
            arm: input.arm?.trim() || null,
            notes: input.notes?.trim() || null,
            source: "mcp",
            createdAt: nowS,
          })
          .onConflictDoNothing()
          .returning({ id: bloodPressureReadings.id });
        return { logged: true, id: ins[0]?.id ?? null, duplicate: ins.length === 0, day, category: classifyBloodPressure(input.systolic, input.diastolic, ctx.profile.bpGuideline) };
      });
    }

    case "log_water": {
      const { ml, at, idempotencyKey } = parseArgs(z.object({ ml: z.number().int().min(10).max(5000), at: AtOpt, idempotencyKey: z.string().max(120).optional() }), rawArgs);
      return withIdempotency(ctx, "log_water", idempotencyKey, async () => {
        const r = await logFor(ctx.userId, { kind: "water", ml, at });
        if (!r.ok) throw new AgentToolError(r.error, 400, "VALIDATION_ERROR");
        return { logged: true };
      });
    }

    case "log_food": {
      const input = parseArgs(
        z.object({
          name: z.string().max(80).optional(),
          meal: z.enum(keys(MEALS)),
          kcal: z.number().int().min(0).max(10_000),
          protein: z.number().min(0).max(1000).optional(),
          carbs: z.number().min(0).max(1000).optional(),
          fat: z.number().min(0).max(1000).optional(),
          fiber: z.number().min(0).max(500).optional(),
          sodiumMg: z.number().min(0).max(50_000).optional(),
          sugar: z.number().min(0).max(1000).optional(),
          caffeineMg: z.number().min(0).max(5000).optional(),
          alcoholG: z.number().min(0).max(1000).optional(),
          at: AtOpt,
          idempotencyKey: z.string().max(120).optional(),
        }),
        rawArgs,
      );
      return withIdempotency(ctx, "log_food", input.idempotencyKey, async () => {
        const r = await logFor(ctx.userId, {
          kind: "food",
          name: input.name ?? "",
          meal: input.meal,
          kcal: input.kcal,
          protein: input.protein ?? null,
          carbs: input.carbs ?? null,
          fat: input.fat ?? null,
          at: input.at,
        });
        if (!r.ok) throw new AgentToolError(r.error, 400, "VALIDATION_ERROR");
        const hasMicros =
          input.fiber != null || input.sodiumMg != null || input.sugar != null || input.caffeineMg != null || input.alcoholG != null;
        if (hasMicros) {
          const [latest] = await ctx.db
            .select()
            .from(loggedEntries)
            .where(and(eq(loggedEntries.userId, ctx.userId), eq(loggedEntries.type, "nutrition-log"), eq(loggedEntries.source, "pulse")))
            .orderBy(desc(loggedEntries.createdAt))
            .limit(1);
          if (latest) {
            const merged = {
              ...(latest.data as Record<string, unknown>),
              ...(input.fiber != null && { fiber: input.fiber }),
              ...(input.sodiumMg != null && { sodiumMg: input.sodiumMg }),
              ...(input.sugar != null && { sugar: input.sugar }),
              ...(input.caffeineMg != null && { caffeineMg: input.caffeineMg }),
              ...(input.alcoholG != null && { alcoholG: input.alcoholG }),
            };
            await ctx.db.update(loggedEntries).set({ data: merged }).where(and(eq(loggedEntries.userId, ctx.userId), eq(loggedEntries.id, latest.id)));
          }
        }
        return { logged: true };
      });
    }

    case "log_weight": {
      const input = parseArgs(
        z.object({ kg: z.number().min(20).max(300), fatPct: z.number().min(2).max(75).optional(), at: AtOpt, idempotencyKey: z.string().max(120).optional() }),
        rawArgs,
      );
      return withIdempotency(ctx, "log_weight", input.idempotencyKey, async () => {
        const r = await logFor(ctx.userId, { kind: "weight", kg: input.kg, fatPct: input.fatPct ?? null, at: input.at });
        if (!r.ok) throw new AgentToolError(r.error, 400, "VALIDATION_ERROR");
        return { logged: true };
      });
    }

    case "log_mood": {
      const input = parseArgs(
        z.object({ moods: z.array(z.enum(keys(MOODS))).min(1).max(5), valence: z.enum(keys(VALENCES)).optional(), at: AtOpt, idempotencyKey: z.string().max(120).optional() }),
        rawArgs,
      );
      return withIdempotency(ctx, "log_mood", input.idempotencyKey, async () => {
        const r = await logFor(ctx.userId, { kind: "mood", moods: input.moods, valence: input.valence ?? null, at: input.at });
        if (!r.ok) throw new AgentToolError(r.error, 400, "VALIDATION_ERROR");
        return { logged: true };
      });
    }

    case "log_symptoms": {
      const female = ctx.profile.sex === "female";
      const allowed = SYMPTOMS.filter((s) => female || !CYCLE_SYMPTOMS.has(s[0]));
      const input = parseArgs(
        z.object({ symptoms: z.array(z.enum(keys(allowed))).min(1).max(10), at: AtOpt, idempotencyKey: z.string().max(120).optional() }),
        rawArgs,
      );
      return withIdempotency(ctx, "log_symptoms", input.idempotencyKey, async () => {
        const r = await logFor(ctx.userId, { kind: "symptoms", symptoms: input.symptoms, at: input.at });
        if (!r.ok) throw new AgentToolError(r.error, 400, "VALIDATION_ERROR");
        return { logged: true };
      });
    }

    case "update_goals": {
      const input = parseArgs(
        z.object({
          sleepHoursTarget: z.number().min(4).max(12).optional(),
          strainTarget: z.number().min(4).max(21).optional(),
          zone13MinTarget: z.number().int().min(0).max(1500).optional(),
          zone45MinTarget: z.number().int().min(0).max(1000).optional(),
          strengthMinTarget: z.number().int().min(0).max(1000).optional(),
          stepsDailyTarget: z.number().int().min(1000).max(50000).optional(),
          caloriesDailyTarget: z.number().int().min(800).max(8000).nullable().optional(),
          idempotencyKey: z.string().max(120).optional(),
        }),
        rawArgs,
      );
      return withIdempotency(ctx, "update_goals", input.idempotencyKey, async () => {
        const [existing] = await ctx.db.select().from(weeklyGoals).where(eq(weeklyGoals.userId, ctx.userId));
        const nowS = Math.floor(Date.now() / 1000);
        const row = {
          userId: ctx.userId,
          sleepHoursTarget: input.sleepHoursTarget ?? existing?.sleepHoursTarget ?? 7.5,
          strainTarget: input.strainTarget ?? existing?.strainTarget ?? 12,
          zone13MinTarget: input.zone13MinTarget ?? existing?.zone13MinTarget ?? 150,
          zone45MinTarget: input.zone45MinTarget ?? existing?.zone45MinTarget ?? 75,
          strengthMinTarget: input.strengthMinTarget ?? existing?.strengthMinTarget ?? 60,
          stepsDailyTarget: input.stepsDailyTarget ?? existing?.stepsDailyTarget ?? 8000,
          caloriesDailyTarget: input.caloriesDailyTarget !== undefined ? input.caloriesDailyTarget : (existing?.caloriesDailyTarget ?? null),
          updatedAt: nowS,
        };
        await ctx.db.insert(weeklyGoals).values(row).onConflictDoUpdate({ target: weeklyGoals.userId, set: row });
        return getGoals(ctx);
      });
    }

    case "simulate_health_age":
      return handleSimulateHealthAge(ctx, rawArgs);

    case "get_ckm_profile":
      return handleGetCkmProfile(ctx, rawArgs);

    case "log_lab_result":
      return handleLogLabResult(ctx, rawArgs);

    case "list_lab_results":
      return handleListLabResults(ctx, rawArgs);

    case "delete_lab_result":
      return handleDeleteLabResult(ctx, rawArgs);

    case "trigger_sync":
      return syncAndWait(ctx.userId);

    default:
      throw new AgentToolError(`Unknown tool: ${tool}`, 404, "NOT_FOUND");
  }
}
