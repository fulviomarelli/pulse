// Pillar 3: Data hygiene, non-destructive deduplication/merging, reversible activity overrides,
// data point flagging, full audit log & rollback, and optional manual workouts.
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import {
  activityOverrides,
  dailyMetrics,
  dataPointFlags,
  exercises,
  exerciseTelemetry,
  injuries,
  intradayBiometrics,
  mcpAuditLog,
  plannedWorkouts,
  savedReports,
  sleepSessions,
  trainingPlans,
} from "../db/schema";
import { todayOf, type QueryCtx } from "../queries/common";
import { addDays } from "../time";
import { AgentToolError, overlapRatio, parseArgs, recordMutation, richnessScore, round, tsPair, withIdempotency } from "./common";

type AuditIssue = {
  issueId: string;
  kind: "duplicate" | "outlier" | "gap" | "zone_conflict" | "sensor_artifact" | "misclassified";
  severity: "info" | "warning" | "error";
  entityType: string;
  entityIds: string[];
  day: string;
  evidence: Record<string, unknown>;
  suggestedAction: string;
};

async function findDuplicateClusters(ctx: QueryCtx, from: string, to: string, includeMerged = false) {
  const [exRows, ovRows, telRows] = await Promise.all([
    ctx.db
      .select()
      .from(exercises)
      .where(and(eq(exercises.userId, ctx.userId), gte(exercises.day, from), lte(exercises.day, to))),
    ctx.db.select().from(activityOverrides).where(eq(activityOverrides.userId, ctx.userId)),
    ctx.db.select({ exerciseId: exerciseTelemetry.exerciseId }).from(exerciseTelemetry).where(eq(exerciseTelemetry.userId, ctx.userId)),
  ]);
  const ovMap = new Map(ovRows.map((o) => [o.activityId, o]));
  const telSet = new Set(telRows.map((t) => t.exerciseId));
  const active = includeMerged ? exRows : exRows.filter((e) => !ovMap.get(e.id)?.hidden && !ovMap.get(e.id)?.mergedInto);
  active.sort((a, b) => a.startTs - b.startTs);

  // Union-find clusters for overlapping workouts (>=60% overlap relative to shorter interval)
  const parent = new Map(active.map((e) => [e.id, e.id]));
  const find = (x: string): string => (parent.get(x) === x ? x : find(parent.get(x)!));
  const union = (a: string, b: string) => parent.set(find(a), find(b));

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      if (active[j].startTs > active[i].endTs + 60) break;
      if (overlapRatio(active[i].startTs, active[i].endTs, active[j].startTs, active[j].endTs) >= 0.6) {
        union(active[i].id, active[j].id);
      }
    }
  }

  const groups = new Map<string, typeof active>();
  for (const e of active) {
    const root = find(e.id);
    const list = groups.get(root) ?? [];
    list.push(e);
    groups.set(root, list);
  }
  return [...groups.values()]
    .filter((g) => g.length >= 2)
    .map((g) => {
      const scored = g
        .map((e) => ({ e, score: richnessScore({ ...e, hasTelemetry: telSet.has(e.id) }) }))
        .sort((a, b) => b.score - a.score || (b.e.endTs - b.e.startTs) - (a.e.endTs - a.e.startTs));
      return {
        day: scored[0].e.day,
        keep: scored[0].e,
        keepScore: scored[0].score,
        duplicates: scored.slice(1).map((s) => s.e),
      };
    });
}

export async function handleAuditDataQuality(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
      checks: z
        .array(z.enum(["duplicates", "outliers", "gaps", "zone_conflicts", "sensor_artifacts", "misclassified"]))
        .default(["duplicates", "outliers", "gaps", "sensor_artifacts", "misclassified"]),
    }),
    rawArgs,
  );
  const to = input.to ?? todayOf(ctx);
  const from = input.from ?? addDays(to, -29);
  const issues: AuditIssue[] = [];
  const wanted = new Set(input.checks);

  if (wanted.has("duplicates")) {
    const clusters = await findDuplicateClusters(ctx, from, to, false);
    for (const c of clusters) {
      issues.push({
        issueId: `dup_${c.day}_${c.keep.startTs}`,
        kind: "duplicate",
        severity: "warning",
        entityType: "exercise",
        entityIds: [c.keep.id, ...c.duplicates.map((d) => d.id)],
        day: c.day,
        evidence: {
          keepId: c.keep.id,
          keepSource: c.keep.source,
          keepScore: c.keepScore,
          duplicates: c.duplicates.map((d) => ({
            id: d.id,
            source: d.source,
            type: d.type,
            durationSec: d.endTs - d.startTs,
            calories: d.calories,
            avgHrBpm: d.avgHrBpm,
            distanceM: d.distanceM,
          })),
        },
        suggestedAction: `deduplicate_activities(keepId="${c.keep.id}", activityIds=${JSON.stringify([c.keep.id, ...c.duplicates.map((d) => d.id)])})`,
      });
    }
  }

  if (wanted.has("outliers")) {
    const dm = await ctx.db
      .select()
      .from(dailyMetrics)
      .where(and(eq(dailyMetrics.userId, ctx.userId), gte(dailyMetrics.day, from), lte(dailyMetrics.day, to)))
      .orderBy(dailyMetrics.day);
    let prevVo2: { day: string; v: number } | null = null;
    for (const r of dm) {
      const vo2 = r.vo2maxRun ?? r.vo2maxDaily ?? r.vo2maxGeneric;
      if (vo2 != null) {
        if (prevVo2 && Math.abs(vo2 - prevVo2.v) > 3) {
          issues.push({
            issueId: `vo2_jump_${r.day}`,
            kind: "outlier",
            severity: "warning",
            entityType: "vo2max",
            entityIds: [r.day],
            day: r.day,
            evidence: { previousDay: prevVo2.day, previous: prevVo2.v, current: vo2, delta: round(vo2 - prevVo2.v, 1) },
            suggestedAction: `flag_data_point(entityType="vo2max", day="${r.day}", flag="outlier_suspect")`,
          });
        }
        prevVo2 = { day: r.day, v: vo2 };
      }
    }
  }

  if (wanted.has("sensor_artifacts")) {
    const bios = await ctx.db
      .select()
      .from(intradayBiometrics)
      .where(and(eq(intradayBiometrics.userId, ctx.userId), gte(intradayBiometrics.day, from), lte(intradayBiometrics.day, to), eq(intradayBiometrics.type, "spo2_intraday")));
    for (const b of bios) {
      const raw = b.data as { points?: { value?: number; percentage?: number; v?: number }[] } | unknown[];
      const pts = Array.isArray(raw) ? raw : raw?.points ?? [];
      const below90 = pts.filter((p) => {
        const val = typeof p === "number" ? p : ((p as Record<string, unknown>)?.value ?? (p as Record<string, unknown>)?.percentage ?? (p as Record<string, unknown>)?.v);
        return typeof val === "number" && val < 90;
      });
      if (below90.length > 0) {
        issues.push({
          issueId: `spo2_art_${b.day}`,
          kind: "sensor_artifact",
          severity: below90.length >= 5 ? "warning" : "info",
          entityType: "spo2",
          entityIds: [b.day],
          day: b.day,
          evidence: { below90Count: below90.length, totalPoints: pts.length },
          suggestedAction: `flag_data_point(entityType="spo2", day="${b.day}", flag="artifact")`,
        });
      }
    }
  }

  if (wanted.has("misclassified")) {
    const exs = await ctx.db
      .select()
      .from(exercises)
      .where(and(eq(exercises.userId, ctx.userId), gte(exercises.day, from), lte(exercises.day, to)));
    for (const e of exs) {
      if (!/^(WORKOUT|OTHER|GENERIC)/i.test(e.type)) continue;
      const durMin = (e.endTs - e.startTs) / 60;
      const distKm = (e.distanceM ?? 0) / 1000;
      if (distKm >= 1.5 && durMin > 0 && distKm / (durMin / 60) >= 7.5) {
        issues.push({
          issueId: `misc_${e.id}`,
          kind: "misclassified",
          severity: "info",
          entityType: "exercise",
          entityIds: [e.id],
          day: e.day,
          evidence: { currentType: e.type, distanceKm: round(distKm, 2), speedKmh: round(distKm / (durMin / 60), 1) },
          suggestedAction: `update_activity_override(activityId="${e.id}", patch={"type":"RUNNING","name":"Running"})`,
        });
      }
    }
  }

  if (wanted.has("gaps")) {
    const sleeps = await ctx.db
      .select({ day: sleepSessions.day })
      .from(sleepSessions)
      .where(and(eq(sleepSessions.userId, ctx.userId), gte(sleepSessions.day, from), lte(sleepSessions.day, to)));
    const sleepDays = new Set(sleeps.map((s) => s.day));
    const missing: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) if (!sleepDays.has(d)) missing.push(d);
    if (missing.length > 0) {
      issues.push({
        issueId: `gap_sleep_${from}_${to}`,
        kind: "gap",
        severity: missing.length > 7 ? "warning" : "info",
        entityType: "sleep",
        entityIds: missing.slice(0, 30),
        day: missing[0],
        evidence: { missingDaysCount: missing.length, sampleDays: missing.slice(0, 10) },
        suggestedAction: "trigger_sync()",
      });
    }
  }

  return { from, to, checks: [...wanted], issueCount: issues.length, issues };
}

export async function handleDeduplicateActivities(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
      activityIds: z.array(z.string().min(1)).optional(),
      keepId: z.string().min(1).optional(),
      strategy: z.enum(["richest_telemetry", "prefer_source"]).default("richest_telemetry"),
      preferSource: z.string().optional(),
      dryRun: z.boolean().default(true),
      reason: z.string().max(300).default("Deduplicate overlapping workouts"),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );

  const actions: { keepId: string; hideId: string; day: string; keepSource: string; hideSource: string }[] = [];

  if (input.activityIds?.length) {
    const rows = await ctx.db
      .select()
      .from(exercises)
      .where(and(eq(exercises.userId, ctx.userId), inArray(exercises.id, input.activityIds)));
    if (rows.length < 2) return { dryRun: input.dryRun, plannedCount: 0, actions: [] };
    const telRows = await ctx.db
      .select({ exerciseId: exerciseTelemetry.exerciseId })
      .from(exerciseTelemetry)
      .where(and(eq(exerciseTelemetry.userId, ctx.userId), inArray(exerciseTelemetry.exerciseId, input.activityIds)));
    const telSet = new Set(telRows.map((t) => t.exerciseId));
    let keep = input.keepId ? rows.find((r) => r.id === input.keepId) : undefined;
    if (!keep) {
      const sorted = [...rows].sort((a, b) => {
        if (input.strategy === "prefer_source" && input.preferSource) {
          const ap = a.source.toUpperCase() === input.preferSource.toUpperCase() ? 1 : 0;
          const bp = b.source.toUpperCase() === input.preferSource.toUpperCase() ? 1 : 0;
          if (ap !== bp) return bp - ap;
        }
        return richnessScore({ ...b, hasTelemetry: telSet.has(b.id) }) - richnessScore({ ...a, hasTelemetry: telSet.has(a.id) });
      });
      keep = sorted[0];
    }
    for (const r of rows) {
      if (r.id === keep.id) continue;
      actions.push({ keepId: keep.id, hideId: r.id, day: keep.day, keepSource: keep.source, hideSource: r.source });
    }
  } else {
    const to = input.to ?? todayOf(ctx);
    const from = input.from ?? addDays(to, -180);
    const clusters = await findDuplicateClusters(ctx, from, to, false);
    for (const c of clusters) {
      for (const dup of c.duplicates) {
        actions.push({ keepId: c.keep.id, hideId: dup.id, day: c.day, keepSource: c.keep.source, hideSource: dup.source });
      }
    }
  }

  if (input.dryRun) return { dryRun: true, plannedCount: actions.length, actions };

  return withIdempotency(ctx, "deduplicate_activities", input.idempotencyKey, async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const mutationIds: string[] = [];
    for (const a of actions) {
      const [before] = await ctx.db
        .select()
        .from(activityOverrides)
        .where(and(eq(activityOverrides.userId, ctx.userId), eq(activityOverrides.activityId, a.hideId)));
      const after = {
        userId: ctx.userId,
        activityId: a.hideId,
        hidden: true,
        mergedInto: a.keepId,
        name: before?.name ?? null,
        type: before?.type ?? null,
        excludeFromLoad: before?.excludeFromLoad ?? true,
        excludeFromVo2max: before?.excludeFromVo2max ?? true,
        excludeFromBaseline: before?.excludeFromBaseline ?? false,
        rpe: before?.rpe ?? null,
        surface: before?.surface ?? null,
        elevationGainM: before?.elevationGainM ?? null,
        tags: before?.tags ?? ["deduplicated"],
        notes: before?.notes ?? null,
        reason: input.reason,
        updatedAt: nowS,
      };
      await ctx.db
        .insert(activityOverrides)
        .values(after)
        .onConflictDoUpdate({ target: [activityOverrides.userId, activityOverrides.activityId], set: after });
      mutationIds.push(
        await recordMutation(ctx, {
          tool: "deduplicate_activities",
          entityType: "activity_override",
          entityId: a.hideId,
          before: before ?? null,
          after,
          reason: input.reason,
        }),
      );
    }
    return { dryRun: false, appliedCount: actions.length, mutationIds, actions };
  });
}

export async function handleUpdateActivityOverride(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      activityId: z.string().min(1).max(150),
      patch: z.object({
        name: z.string().max(120).nullable().optional(),
        type: z.string().max(60).nullable().optional(),
        excludeFromLoad: z.boolean().optional(),
        excludeFromVo2max: z.boolean().optional(),
        excludeFromBaseline: z.boolean().optional(),
        rpe: z.number().int().min(1).max(10).nullable().optional(),
        surface: z.string().max(40).nullable().optional(),
        elevationGainM: z.number().min(0).max(20_000).nullable().optional(),
        tags: z.array(z.string().max(40)).max(20).optional(),
        notes: z.string().max(1000).nullable().optional(),
      }),
      reason: z.string().max(300).optional(),
      dryRun: z.boolean().default(false),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  const [ex] = await ctx.db.select({ id: exercises.id }).from(exercises).where(and(eq(exercises.userId, ctx.userId), eq(exercises.id, input.activityId)));
  if (!ex) throw new AgentToolError(`Activity not found: ${input.activityId}`, 404, "NOT_FOUND");
  const [before] = await ctx.db
    .select()
    .from(activityOverrides)
    .where(and(eq(activityOverrides.userId, ctx.userId), eq(activityOverrides.activityId, input.activityId)));
  const nowS = Math.floor(Date.now() / 1000);
  const after = {
    userId: ctx.userId,
    activityId: input.activityId,
    hidden: before?.hidden ?? false,
    mergedInto: before?.mergedInto ?? null,
    name: input.patch.name !== undefined ? input.patch.name : (before?.name ?? null),
    type: input.patch.type !== undefined ? input.patch.type : (before?.type ?? null),
    excludeFromLoad: input.patch.excludeFromLoad ?? before?.excludeFromLoad ?? false,
    excludeFromVo2max: input.patch.excludeFromVo2max ?? before?.excludeFromVo2max ?? false,
    excludeFromBaseline: input.patch.excludeFromBaseline ?? before?.excludeFromBaseline ?? false,
    rpe: input.patch.rpe !== undefined ? input.patch.rpe : (before?.rpe ?? null),
    surface: input.patch.surface !== undefined ? input.patch.surface : (before?.surface ?? null),
    elevationGainM: input.patch.elevationGainM !== undefined ? input.patch.elevationGainM : (before?.elevationGainM ?? null),
    tags: input.patch.tags !== undefined ? input.patch.tags : (before?.tags ?? []),
    notes: input.patch.notes !== undefined ? input.patch.notes : (before?.notes ?? null),
    reason: input.reason ?? before?.reason ?? null,
    updatedAt: nowS,
  };
  if (input.dryRun) return { dryRun: true, before: before ?? null, after };
  return withIdempotency(ctx, "update_activity_override", input.idempotencyKey, async () => {
    await ctx.db
      .insert(activityOverrides)
      .values(after)
      .onConflictDoUpdate({ target: [activityOverrides.userId, activityOverrides.activityId], set: after });
    const mutationId = await recordMutation(ctx, {
      tool: "update_activity_override",
      entityType: "activity_override",
      entityId: input.activityId,
      before: before ?? null,
      after,
      reason: input.reason,
    });
    return { override: after, mutationId };
  });
}

export async function handleSetActivityHidden(rawArgs: unknown, ctx: QueryCtx, hidden: boolean) {
  const input = parseArgs(
    z.object({
      activityId: z.string().min(1).max(150),
      reason: z.string().max(300).optional(),
      dryRun: z.boolean().default(hidden),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  const [ex] = await ctx.db.select({ id: exercises.id }).from(exercises).where(and(eq(exercises.userId, ctx.userId), eq(exercises.id, input.activityId)));
  if (!ex) throw new AgentToolError(`Activity not found: ${input.activityId}`, 404, "NOT_FOUND");
  const [before] = await ctx.db
    .select()
    .from(activityOverrides)
    .where(and(eq(activityOverrides.userId, ctx.userId), eq(activityOverrides.activityId, input.activityId)));
  const after = {
    userId: ctx.userId,
    activityId: input.activityId,
    hidden,
    mergedInto: hidden ? (before?.mergedInto ?? null) : null,
    name: before?.name ?? null,
    type: before?.type ?? null,
    excludeFromLoad: hidden ? true : (before?.excludeFromLoad ?? false),
    excludeFromVo2max: hidden ? true : (before?.excludeFromVo2max ?? false),
    excludeFromBaseline: before?.excludeFromBaseline ?? false,
    rpe: before?.rpe ?? null,
    surface: before?.surface ?? null,
    elevationGainM: before?.elevationGainM ?? null,
    tags: before?.tags ?? [],
    notes: before?.notes ?? null,
    reason: input.reason ?? before?.reason ?? null,
    updatedAt: Math.floor(Date.now() / 1000),
  };
  if (input.dryRun) return { dryRun: true, before: before ?? null, after };
  const tool = hidden ? "hide_activity" : "restore_activity";
  return withIdempotency(ctx, tool, input.idempotencyKey, async () => {
    await ctx.db
      .insert(activityOverrides)
      .values(after)
      .onConflictDoUpdate({ target: [activityOverrides.userId, activityOverrides.activityId], set: after });
    const mutationId = await recordMutation(ctx, {
      tool,
      entityType: "activity_override",
      entityId: input.activityId,
      before: before ?? null,
      after,
      reason: input.reason,
    });
    return { override: after, mutationId };
  });
}

export async function handleFlagDataPoint(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      entityType: z.enum(["sleep", "spo2", "hrv", "rhr", "vo2max", "weight", "blood_pressure", "day"]),
      day: z.iso.date(),
      endDay: z.iso.date().optional(),
      flag: z.enum(["exclude_from_baseline", "artifact", "outlier_suspect", "illness", "travel"]),
      reason: z.string().max(300).optional(),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  return withIdempotency(ctx, "flag_data_point", input.idempotencyKey, async () => {
    const id = `flag_${randomUUID().slice(0, 12)}`;
    const row = {
      userId: ctx.userId,
      id,
      entityType: input.entityType,
      day: input.day,
      endDay: input.endDay ?? null,
      flag: input.flag,
      reason: input.reason ?? null,
      createdAt: Math.floor(Date.now() / 1000),
    };
    await ctx.db.insert(dataPointFlags).values(row);
    const mutationId = await recordMutation(ctx, { tool: "flag_data_point", entityType: "data_point_flag", entityId: id, before: null, after: row, reason: input.reason });
    return { flag: row, mutationId };
  });
}

export async function handleListMutations(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      limit: z.number().int().min(1).max(200).default(50),
      includeReverted: z.boolean().default(true),
    }),
    rawArgs,
  );
  const rows = await ctx.db
    .select()
    .from(mcpAuditLog)
    .where(input.includeReverted ? eq(mcpAuditLog.userId, ctx.userId) : and(eq(mcpAuditLog.userId, ctx.userId), eq(mcpAuditLog.reverted, false)))
    .orderBy(desc(mcpAuditLog.ts))
    .limit(input.limit);
  return {
    count: rows.length,
    mutations: rows.map((r) => ({ ...r, at: tsPair(r.ts, ctx.timeZone) })),
  };
}

export async function handleRevertMutation(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      mutationId: z.string().min(1).max(100),
      dryRun: z.boolean().default(true),
    }),
    rawArgs,
  );
  const [m] = await ctx.db.select().from(mcpAuditLog).where(and(eq(mcpAuditLog.userId, ctx.userId), eq(mcpAuditLog.id, input.mutationId)));
  if (!m) throw new AgentToolError(`Mutation not found: ${input.mutationId}`, 404, "NOT_FOUND");
  if (m.reverted) throw new AgentToolError("Mutation already reverted", 409, "CONFLICT");
  if (input.dryRun) return { dryRun: true, mutation: m };

  const tableMap = {
    activity_override: { table: activityOverrides, idCol: activityOverrides.activityId },
    data_point_flag: { table: dataPointFlags, idCol: dataPointFlags.id },
    training_plan: { table: trainingPlans, idCol: trainingPlans.id },
    planned_workout: { table: plannedWorkouts, idCol: plannedWorkouts.id },
    injury: { table: injuries, idCol: injuries.id },
    saved_report: { table: savedReports, idCol: savedReports.id },
  } as const;

  const target = tableMap[m.entityType as keyof typeof tableMap];
  if (!target) throw new AgentToolError(`Revert not supported for entityType: ${m.entityType}`, 400, "VALIDATION_ERROR");

  await ctx.db.transaction(async (tx) => {
    if (m.before == null) {
      await tx.delete(target.table).where(and(eq(target.table.userId, ctx.userId), eq(target.idCol, m.entityId)));
    } else {
      const before = m.before as Record<string, unknown>;
      await tx
        .insert(target.table)
        .values({ ...before, userId: ctx.userId } as never)
        .onConflictDoUpdate({
          target: [target.table.userId, target.idCol],
          set: { ...before, userId: ctx.userId } as never,
        });
    }
    await tx
      .update(mcpAuditLog)
      .set({ reverted: true, revertedAt: Math.floor(Date.now() / 1000) })
      .where(and(eq(mcpAuditLog.userId, ctx.userId), eq(mcpAuditLog.id, m.id)));
  });

  return { reverted: true, mutationId: m.id, entityType: m.entityType, entityId: m.entityId };
}

export async function handleCreateManualActivity(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      day: z.iso.date(),
      startTime: z.string().regex(/^\d{2}:\d{2}$/),
      durationMin: z.number().int().min(1).max(720),
      type: z.string().min(1).max(60),
      name: z.string().max(120).optional(),
      calories: z.number().min(0).max(10_000).nullable().optional(),
      distanceM: z.number().min(0).max(300_000).nullable().optional(),
      affectsLoad: z.boolean().default(true),
      notes: z.string().max(1000).optional(),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  return withIdempotency(ctx, "create_manual_activity", input.idempotencyKey, async () => {
    const startTs = Math.floor(Date.parse(`${input.day}T${input.startTime}:00Z`) / 1000);
    const endTs = startTs + input.durationMin * 60;
    const id = `manual:${randomUUID().slice(0, 12)}`;
    const row = {
      userId: ctx.userId,
      id,
      day: input.day,
      startTs,
      endTs,
      type: input.type.toUpperCase(),
      name: input.name ?? input.type,
      calories: input.calories ?? null,
      distanceM: input.distanceM ?? null,
      source: "manual",
    };
    await ctx.db.insert(exercises).values(row);
    if (!input.affectsLoad || input.notes) {
      await ctx.db.insert(activityOverrides).values({
        userId: ctx.userId,
        activityId: id,
        hidden: false,
        excludeFromLoad: !input.affectsLoad,
        excludeFromVo2max: true,
        excludeFromBaseline: false,
        tags: ["manual"],
        notes: input.notes ?? null,
        updatedAt: Math.floor(Date.now() / 1000),
      });
    }
    const mutationId = await recordMutation(ctx, { tool: "create_manual_activity", entityType: "exercise", entityId: id, before: null, after: row });
    return { activity: row, mutationId };
  });
}
