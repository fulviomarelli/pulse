// Pillar 1: Structured training plans, planned workouts with interval steps,
// guardrail validation engine, activity auto-linking, and workout export.
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { z } from "zod";
import { STRENGTH_TYPES } from "@/core/algorithms/healthspan";
import { toStrainScale } from "@/core/scoring/strain";
import { exercises, injuries, plannedWorkouts, trainingPlans } from "../db/schema";
import { loadDays, todayOf, type QueryCtx } from "../queries/common";
import { getRecovery } from "../queries/recovery";
import { addDays, daysBetween } from "../time";
import { AgentToolError, parseArgs, recordMutation, round, withIdempotency } from "./common";

const PlanGoal = z.enum(["vo2max", "10k", "base", "hypertrophy", "rehab", "cut"]);
const PlanStatus = z.enum(["draft", "active", "paused", "completed", "archived"]);

const ConstraintsSchema = z
  .object({
    daysAvailable: z.array(z.string()).optional(),
    maxSessionMin: z.number().int().min(10).max(480).optional(),
    maxWeeklyStrain: z.number().min(10).max(200).optional(),
    equipment: z.array(z.string()).optional(),
    noEveningTrainingDays: z.array(z.string()).optional(),
    injuries: z.array(z.string()).optional(),
  })
  .default({});

const PhaseSchema = z.object({
  name: z.string().min(1).max(80),
  startDay: z.iso.date(),
  endDay: z.iso.date(),
  focus: z.string().max(120).optional(),
  weeklyVolumeTarget: z.number().min(0).optional(),
  intensitySplit: z
    .object({
      z12Pct: z.number().min(0).max(100),
      z3Pct: z.number().min(0).max(100),
      z45Pct: z.number().min(0).max(100),
    })
    .optional(),
});

const StepSchema = z.object({
  kind: z.enum(["warmup", "work", "recovery", "cooldown"]),
  durationSec: z.number().int().min(1).max(86_400).optional(),
  distanceM: z.number().min(1).max(200_000).optional(),
  repeat: z.number().int().min(1).max(100).optional(),
  targetType: z.enum(["hr", "hr_pct", "zone", "pace", "rpe", "power"]).optional(),
  targetLow: z.number().optional(),
  targetHigh: z.number().optional(),
  gateCondition: z
    .object({
      hrBelow: z.number().min(40).max(220).optional(),
      maxExtraSec: z.number().int().min(0).max(600).optional(),
    })
    .optional(),
  label: z.string().max(100).optional(),
});

const PlannedWorkoutSchema = z.object({
  id: z.string().min(1).max(100).optional(),
  planId: z.string().min(1).max(100).nullable().optional(),
  day: z.iso.date(),
  window: z.enum(["morning", "midday", "evening", "any"]).default("any"),
  type: z.string().min(1).max(40),
  title: z.string().min(1).max(120),
  priority: z.enum(["key", "support", "optional"]).default("support"),
  targetDurationMin: z.number().int().min(1).max(600).nullable().optional(),
  targetDistanceKm: z.number().min(0.1).max(300).nullable().optional(),
  targetStrainRange: z.tuple([z.number().min(0).max(21), z.number().min(0).max(21)]).nullable().optional(),
  expectedRecoveryHours: z.number().int().min(0).max(168).nullable().optional(),
  fuelingNotes: z.string().max(500).nullable().optional(),
  steps: z.array(StepSchema).default([]),
  status: z.enum(["planned", "completed", "skipped"]).optional(),
});

function estimateIntensityBucket(w: { type: string; title: string; steps?: z.infer<typeof StepSchema>[]; targetStrainMin?: number | null; targetStrainMax?: number | null }): "high" | "gray" | "easy" | "strength" | "rest" {
  const t = w.type.toLowerCase();
  if (t === "rest" || t === "mobility") return "rest";
  if (t === "strength" || STRENGTH_TYPES.test(t)) return "strength";
  const steps = w.steps ?? [];
  const workSteps = steps.filter((s) => s.kind === "work");
  if (workSteps.some((s) => (s.targetType === "zone" && (s.targetLow ?? 0) >= 4) || (s.targetType === "hr_pct" && (s.targetLow ?? 0) >= 85) || (s.targetType === "rpe" && (s.targetLow ?? 0) >= 8))) {
    return "high";
  }
  if (/\b(4x4|vo2|interval|hiit|sprint|threshold|tempo|z4|z5)\b/i.test(w.title)) return "high";
  const strainMid = w.targetStrainMin != null && w.targetStrainMax != null ? (w.targetStrainMin + w.targetStrainMax) / 2 : (w.targetStrainMax ?? w.targetStrainMin ?? 0);
  if (strainMid >= 14) return "high";
  if (workSteps.some((s) => s.targetType === "zone" && s.targetLow === 3) || /\bz3\b|sweet\s*spot/i.test(w.title)) return "gray";
  return "easy";
}

function estimateStrain(w: { targetDurationMin?: number | null; targetStrainMin?: number | null; targetStrainMax?: number | null; type: string; title: string; steps?: z.infer<typeof StepSchema>[] }): number {
  if (w.targetStrainMin != null && w.targetStrainMax != null) return (w.targetStrainMin + w.targetStrainMax) / 2;
  if (w.targetStrainMax != null) return w.targetStrainMax;
  const dur = w.targetDurationMin ?? 45;
  const bucket = estimateIntensityBucket(w);
  if (bucket === "rest") return 0;
  if (bucket === "high") return round(Math.min(20, 4 + dur * 0.18), 1);
  if (bucket === "strength") return round(Math.min(18, 3 + dur * 0.12), 1);
  if (bucket === "gray") return round(Math.min(18, 3 + dur * 0.14), 1);
  return round(Math.min(15, 2 + dur * 0.09), 1);
}

export async function handleCreatePlan(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      id: z.string().min(1).max(100).optional(),
      name: z.string().min(1).max(120),
      goal: PlanGoal,
      startDay: z.iso.date(),
      endDay: z.iso.date(),
      status: PlanStatus.default("draft"),
      constraints: ConstraintsSchema,
      phases: z.array(PhaseSchema).default([]),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  if (input.endDay < input.startDay) throw new AgentToolError("endDay must be >= startDay", 400, "VALIDATION_ERROR");
  return withIdempotency(ctx, "create_plan", input.idempotencyKey, async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const id = input.id ?? `plan_${randomUUID().slice(0, 12)}`;
    const row = {
      userId: ctx.userId,
      id,
      name: input.name.trim(),
      goal: input.goal,
      startDay: input.startDay,
      endDay: input.endDay,
      status: input.status,
      constraints: input.constraints,
      phases: input.phases,
      createdAt: nowS,
      updatedAt: nowS,
    };
    await ctx.db.insert(trainingPlans).values(row);
    const mutationId = await recordMutation(ctx, { tool: "create_plan", entityType: "training_plan", entityId: id, before: null, after: row });
    return { plan: row, mutationId };
  });
}

export async function handleUpdatePlan(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      id: z.string().min(1).max(100),
      name: z.string().min(1).max(120).optional(),
      goal: PlanGoal.optional(),
      startDay: z.iso.date().optional(),
      endDay: z.iso.date().optional(),
      status: PlanStatus.optional(),
      constraints: ConstraintsSchema.optional(),
      phases: z.array(PhaseSchema).optional(),
      reason: z.string().max(300).optional(),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  return withIdempotency(ctx, "update_plan", input.idempotencyKey, async () => {
    const [before] = await ctx.db.select().from(trainingPlans).where(and(eq(trainingPlans.userId, ctx.userId), eq(trainingPlans.id, input.id)));
    if (!before) throw new AgentToolError(`Plan not found: ${input.id}`, 404, "NOT_FOUND");
    const after = {
      ...before,
      ...(input.name !== undefined && { name: input.name.trim() }),
      ...(input.goal !== undefined && { goal: input.goal }),
      ...(input.startDay !== undefined && { startDay: input.startDay }),
      ...(input.endDay !== undefined && { endDay: input.endDay }),
      ...(input.status !== undefined && { status: input.status }),
      ...(input.constraints !== undefined && { constraints: input.constraints }),
      ...(input.phases !== undefined && { phases: input.phases }),
      updatedAt: Math.floor(Date.now() / 1000),
    };
    if (after.endDay < after.startDay) throw new AgentToolError("endDay must be >= startDay", 400, "VALIDATION_ERROR");
    await ctx.db.update(trainingPlans).set(after).where(and(eq(trainingPlans.userId, ctx.userId), eq(trainingPlans.id, input.id)));
    const mutationId = await recordMutation(ctx, {
      tool: "update_plan",
      entityType: "training_plan",
      entityId: input.id,
      before,
      after,
      reason: input.reason,
    });
    return { plan: after, mutationId };
  });
}

export async function handleGetPlan(rawArgs: unknown, ctx: QueryCtx) {
  const { id } = parseArgs(z.object({ id: z.string().min(1).max(100) }), rawArgs);
  const [plan] = await ctx.db.select().from(trainingPlans).where(and(eq(trainingPlans.userId, ctx.userId), eq(trainingPlans.id, id)));
  if (!plan) throw new AgentToolError(`Plan not found: ${id}`, 404, "NOT_FOUND");
  const workouts = await ctx.db
    .select()
    .from(plannedWorkouts)
    .where(and(eq(plannedWorkouts.userId, ctx.userId), eq(plannedWorkouts.planId, id)))
    .orderBy(asc(plannedWorkouts.day));
  return { plan, workouts };
}

export async function handleListPlans(rawArgs: unknown, ctx: QueryCtx) {
  const { status } = parseArgs(z.object({ status: PlanStatus.optional() }), rawArgs);
  const cond = status
    ? and(eq(trainingPlans.userId, ctx.userId), eq(trainingPlans.status, status))
    : eq(trainingPlans.userId, ctx.userId);
  const plans = await ctx.db.select().from(trainingPlans).where(cond).orderBy(desc(trainingPlans.startDay));
  return { plans };
}

export async function handleDeletePlan(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      id: z.string().min(1).max(100),
      dryRun: z.boolean().default(true),
      reason: z.string().max(300).optional(),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  const [before] = await ctx.db.select().from(trainingPlans).where(and(eq(trainingPlans.userId, ctx.userId), eq(trainingPlans.id, input.id)));
  if (!before) throw new AgentToolError(`Plan not found: ${input.id}`, 404, "NOT_FOUND");
  const linked = await ctx.db
    .select({ id: plannedWorkouts.id })
    .from(plannedWorkouts)
    .where(and(eq(plannedWorkouts.userId, ctx.userId), eq(plannedWorkouts.planId, input.id)));
  if (input.dryRun) return { dryRun: true, wouldDelete: { planId: input.id, name: before.name, plannedWorkoutsCount: linked.length } };
  return withIdempotency(ctx, "delete_plan", input.idempotencyKey, async () => {
    await ctx.db.delete(trainingPlans).where(and(eq(trainingPlans.userId, ctx.userId), eq(trainingPlans.id, input.id)));
    const mutationId = await recordMutation(ctx, {
      tool: "delete_plan",
      entityType: "training_plan",
      entityId: input.id,
      before,
      after: null,
      reason: input.reason,
    });
    return { deleted: true, planId: input.id, mutationId };
  });
}

export async function handleUpsertPlannedWorkouts(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      workouts: z.array(PlannedWorkoutSchema).min(1).max(50),
      reason: z.string().max(300).optional(),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  return withIdempotency(ctx, "upsert_planned_workouts", input.idempotencyKey, async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const saved = [];
    for (const w of input.workouts) {
      const id = w.id ?? `pw_${randomUUID().slice(0, 12)}`;
      if (w.planId) {
        const [plan] = await ctx.db.select({ id: trainingPlans.id }).from(trainingPlans).where(and(eq(trainingPlans.userId, ctx.userId), eq(trainingPlans.id, w.planId)));
        if (!plan) throw new AgentToolError(`Referenced plan not found: ${w.planId}`, 404, "NOT_FOUND");
      }
      const [before] = await ctx.db.select().from(plannedWorkouts).where(and(eq(plannedWorkouts.userId, ctx.userId), eq(plannedWorkouts.id, id)));
      const row = {
        userId: ctx.userId,
        id,
        planId: w.planId ?? before?.planId ?? null,
        day: w.day,
        window: w.window,
        type: w.type.toLowerCase(),
        title: w.title.trim(),
        priority: w.priority,
        targetDurationMin: w.targetDurationMin ?? null,
        targetDistanceKm: w.targetDistanceKm ?? null,
        targetStrainMin: w.targetStrainRange?.[0] ?? null,
        targetStrainMax: w.targetStrainRange?.[1] ?? null,
        expectedRecoveryHours: w.expectedRecoveryHours ?? null,
        fuelingNotes: w.fuelingNotes ?? null,
        steps: w.steps,
        status: w.status ?? before?.status ?? "planned",
        linkedActivityId: before?.linkedActivityId ?? null,
        createdAt: before?.createdAt ?? nowS,
        updatedAt: nowS,
      };
      await ctx.db
        .insert(plannedWorkouts)
        .values(row)
        .onConflictDoUpdate({ target: [plannedWorkouts.userId, plannedWorkouts.id], set: row });
      await recordMutation(ctx, {
        tool: "upsert_planned_workouts",
        entityType: "planned_workout",
        entityId: id,
        before: before ?? null,
        after: row,
        reason: input.reason,
      });
      saved.push(row);
    }
    return { count: saved.length, workouts: saved };
  });
}

export async function handleGetPlannedWorkouts(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      planId: z.string().max(100).optional(),
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
    }),
    rawArgs,
  );
  const today = todayOf(ctx);
  const start = input.from ?? today;
  const end = input.to ?? addDays(start, 13);
  const conds = [eq(plannedWorkouts.userId, ctx.userId)];
  if (input.planId) conds.push(eq(plannedWorkouts.planId, input.planId));
  else {
    conds.push(gte(plannedWorkouts.day, start));
    conds.push(lte(plannedWorkouts.day, end));
  }
  const workouts = await ctx.db.select().from(plannedWorkouts).where(and(...conds)).orderBy(asc(plannedWorkouts.day));
  return { count: workouts.length, workouts };
}

export async function handleDeletePlannedWorkout(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      id: z.string().min(1).max(100),
      dryRun: z.boolean().default(true),
      reason: z.string().max(300).optional(),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  const [before] = await ctx.db.select().from(plannedWorkouts).where(and(eq(plannedWorkouts.userId, ctx.userId), eq(plannedWorkouts.id, input.id)));
  if (!before) throw new AgentToolError(`Planned workout not found: ${input.id}`, 404, "NOT_FOUND");
  if (input.dryRun) return { dryRun: true, wouldDelete: before };
  return withIdempotency(ctx, "delete_planned_workout", input.idempotencyKey, async () => {
    await ctx.db.delete(plannedWorkouts).where(and(eq(plannedWorkouts.userId, ctx.userId), eq(plannedWorkouts.id, input.id)));
    const mutationId = await recordMutation(ctx, {
      tool: "delete_planned_workout",
      entityType: "planned_workout",
      entityId: input.id,
      before,
      after: null,
      reason: input.reason,
    });
    return { deleted: true, id: input.id, mutationId };
  });
}

export async function handleLinkActivityToPlan(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      plannedWorkoutId: z.string().min(1).max(100),
      activityId: z.string().min(1).max(150).optional(),
      autoMatch: z.boolean().default(true),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  return withIdempotency(ctx, "link_activity_to_plan", input.idempotencyKey, async () => {
    const [pw] = await ctx.db.select().from(plannedWorkouts).where(and(eq(plannedWorkouts.userId, ctx.userId), eq(plannedWorkouts.id, input.plannedWorkoutId)));
    if (!pw) throw new AgentToolError(`Planned workout not found: ${input.plannedWorkoutId}`, 404, "NOT_FOUND");
    let matchedId = input.activityId ?? null;
    if (!matchedId && input.autoMatch) {
      const cands = await ctx.db.select().from(exercises).where(and(eq(exercises.userId, ctx.userId), eq(exercises.day, pw.day)));
      const target = pw.type.toLowerCase();
      const sameType = cands.filter((c) => c.type.toLowerCase().includes(target) || target.includes(c.type.toLowerCase().slice(0, 3)));
      const pool = sameType.length ? sameType : cands;
      pool.sort((a, b) => (b.avgHrBpm ? 1 : 0) - (a.avgHrBpm ? 1 : 0) || (b.endTs - b.startTs) - (a.endTs - a.startTs));
      matchedId = pool[0]?.id ?? null;
    }
    if (!matchedId) throw new AgentToolError("No matching activity found for that planned workout", 404, "NOT_FOUND");
    const after = { ...pw, linkedActivityId: matchedId, status: "completed" as const, updatedAt: Math.floor(Date.now() / 1000) };
    await ctx.db
      .update(plannedWorkouts)
      .set({ linkedActivityId: matchedId, status: "completed", updatedAt: after.updatedAt })
      .where(and(eq(plannedWorkouts.userId, ctx.userId), eq(plannedWorkouts.id, pw.id)));
    const mutationId = await recordMutation(ctx, {
      tool: "link_activity_to_plan",
      entityType: "planned_workout",
      entityId: pw.id,
      before: pw,
      after,
    });
    return { plannedWorkoutId: pw.id, linkedActivityId: matchedId, mutationId };
  });
}

export async function handleValidatePlan(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      planId: z.string().max(100).optional(),
      plannedWorkouts: z.array(PlannedWorkoutSchema).optional(),
      horizonDays: z.number().int().min(1).max(60).default(14),
    }),
    rawArgs,
  );
  const today = todayOf(ctx);
  const end = addDays(today, input.horizonDays - 1);
  let constraints: z.infer<typeof ConstraintsSchema> = {};
  let workouts: {
    day: string;
    window: string;
    type: string;
    title: string;
    targetDurationMin?: number | null;
    targetStrainMin?: number | null;
    targetStrainMax?: number | null;
    steps?: z.infer<typeof StepSchema>[];
  }[] = [];

  if (input.planId) {
    const [plan] = await ctx.db.select().from(trainingPlans).where(and(eq(trainingPlans.userId, ctx.userId), eq(trainingPlans.id, input.planId)));
    if (!plan) throw new AgentToolError(`Plan not found: ${input.planId}`, 404, "NOT_FOUND");
    constraints = (plan.constraints ?? {}) as z.infer<typeof ConstraintsSchema>;
    const rows = await ctx.db
      .select()
      .from(plannedWorkouts)
      .where(and(eq(plannedWorkouts.userId, ctx.userId), eq(plannedWorkouts.planId, input.planId)));
    workouts = rows.map((r) => ({ ...r, steps: (r.steps ?? []) as z.infer<typeof StepSchema>[] }));
  } else if (input.plannedWorkouts?.length) {
    workouts = input.plannedWorkouts.map((w) => ({
      day: w.day,
      window: w.window,
      type: w.type,
      title: w.title,
      targetDurationMin: w.targetDurationMin ?? null,
      targetStrainMin: w.targetStrainRange?.[0] ?? null,
      targetStrainMax: w.targetStrainRange?.[1] ?? null,
      steps: w.steps,
    }));
  } else {
    const rows = await ctx.db
      .select()
      .from(plannedWorkouts)
      .where(and(eq(plannedWorkouts.userId, ctx.userId), gte(plannedWorkouts.day, today), lte(plannedWorkouts.day, end)));
    workouts = rows.map((r) => ({ ...r, steps: (r.steps ?? []) as z.infer<typeof StepSchema>[] }));
  }

  const [days, rec, activeInjuries] = await Promise.all([
    loadDays(ctx, addDays(today, -27), today),
    getRecovery(today, ctx),
    ctx.db.select().from(injuries).where(and(eq(injuries.userId, ctx.userId), eq(injuries.status, "active"))),
  ]);

  const errors: { code: string; message: string; days?: string[] }[] = [];
  const warnings: { code: string; message: string; days?: string[] }[] = [];

  const recentStrains: number[] = [];
  for (let d = addDays(today, -27); d <= today; d = addDays(d, 1)) {
    const eff = days.get(d)?.s1?.effort;
    recentStrains.push(eff != null ? toStrainScale(eff) : 0);
  }
  const chronicDaily = recentStrains.reduce((a, b) => a + b, 0) / Math.max(1, recentStrains.length);
  const next7 = workouts.filter((w) => w.day >= today && w.day <= addDays(today, 6));
  const projected7dStrain = next7.reduce((s, w) => s + estimateStrain(w), 0);
  const projectedDaily = projected7dStrain / 7;
  const projectedAcwr = chronicDaily > 0 ? projectedDaily / chronicDaily : null;

  if (projectedAcwr != null && projectedAcwr > 1.5) {
    errors.push({ code: "ACWR_SPIKE", message: `Projected ACWR ${round(projectedAcwr, 2)} exceeds 1.5 (${round(projected7dStrain, 1)} strain next 7d vs ${round(chronicDaily * 7, 1)} chronic weekly).` });
  } else if (projectedAcwr != null && projectedAcwr > 1.3) {
    warnings.push({ code: "ACWR_ELEVATED", message: `Projected ACWR ${round(projectedAcwr, 2)} is elevated (>1.3).` });
  }
  if (constraints.maxWeeklyStrain && projected7dStrain > constraints.maxWeeklyStrain) {
    warnings.push({ code: "WEEKLY_STRAIN_CAP", message: `Planned 7d strain ${round(projected7dStrain, 1)} exceeds constraint ${constraints.maxWeeklyStrain}.` });
  }

  // Consecutive high-intensity or strength days
  const sorted = [...workouts].sort((a, b) => a.day.localeCompare(b.day));
  let highDur = 0;
  let grayDur = 0;
  let easyDur = 0;
  const dayNames = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  for (let i = 0; i < sorted.length; i++) {
    const w = sorted[i];
    const bucket = estimateIntensityBucket(w);
    const dur = w.targetDurationMin ?? 45;
    if (bucket === "high") highDur += dur;
    else if (bucket === "gray") grayDur += dur;
    else if (bucket === "easy") easyDur += dur;

    if (i > 0 && daysBetween(sorted[i - 1].day, w.day) === 1) {
      const prevBucket = estimateIntensityBucket(sorted[i - 1]);
      if (bucket === "high" && prevBucket === "high") {
        warnings.push({ code: "CONSECUTIVE_HIGH_INTENSITY", message: `Back-to-back high-intensity sessions on ${sorted[i - 1].day} and ${w.day}.`, days: [sorted[i - 1].day, w.day] });
      }
      if (bucket === "strength" && prevBucket === "strength") {
        warnings.push({ code: "CONSECUTIVE_STRENGTH", message: `Back-to-back strength sessions on ${sorted[i - 1].day} and ${w.day}.`, days: [sorted[i - 1].day, w.day] });
      }
    }

    const dow = dayNames[new Date(`${w.day}T12:00:00Z`).getUTCDay()];
    if (constraints.noEveningTrainingDays?.map((d) => d.toLowerCase().slice(0, 3)).includes(dow) && w.window === "evening") {
      warnings.push({ code: "EVENING_CONSTRAINT", message: `Evening workout scheduled on restricted day ${w.day} (${w.title}).`, days: [w.day] });
    }
    if (constraints.maxSessionMin && dur > constraints.maxSessionMin) {
      warnings.push({ code: "SESSION_DURATION_CAP", message: `${w.title} (${dur}m) exceeds maxSessionMin (${constraints.maxSessionMin}m).`, days: [w.day] });
    }
    if (w.day === today && rec.recovery.value != null && rec.recovery.value < 40 && bucket === "high") {
      warnings.push({ code: "LOW_RECOVERY_CONFLICT", message: `Today's recovery is ${round(rec.recovery.value)}% while "${w.title}" is high intensity.`, days: [today] });
    }
  }

  if (activeInjuries.length) {
    const highLoad = workouts.filter((w) => ["high", "strength"].includes(estimateIntensityBucket(w)));
    if (highLoad.length) {
      warnings.push({
        code: "ACTIVE_INJURY_CHECK",
        message: `${activeInjuries.length} active injury record(s) (${activeInjuries.map((j) => `${j.area} ${j.severity}/10`).join(", ")}). Review ${highLoad.length} high-load session(s).`,
      });
    }
  }

  const totalEndurance = highDur + grayDur + easyDur;
  const split =
    totalEndurance > 0
      ? {
          z12Pct: round((easyDur / totalEndurance) * 100, 1),
          z3Pct: round((grayDur / totalEndurance) * 100, 1),
          z45Pct: round((highDur / totalEndurance) * 100, 1),
        }
      : null;
  if (split && split.z3Pct > 25) {
    warnings.push({ code: "GRAY_ZONE_HEAVY", message: `Gray-zone (Z3) share is ${split.z3Pct}% (>25%). Consider polarizing closer to 80/20.` });
  }

  return {
    valid: errors.length === 0,
    horizonDays: input.horizonDays,
    workoutCount: workouts.length,
    projected7dStrain: round(projected7dStrain, 1),
    chronicWeeklyStrain: round(chronicDaily * 7, 1),
    projectedAcwr: projectedAcwr == null ? null : round(projectedAcwr, 2),
    currentRecovery: rec.recovery.value == null ? null : round(rec.recovery.value, 0),
    activeInjuries: activeInjuries.map((j) => ({ id: j.id, area: j.area, severity: j.severity, loadRestrictions: j.loadRestrictions })),
    intensitySplit: split,
    errors,
    warnings,
  };
}

export async function handleExportWorkout(rawArgs: unknown, ctx: QueryCtx) {
  const { plannedWorkoutId, format } = parseArgs(
    z.object({
      plannedWorkoutId: z.string().min(1).max(100),
      format: z.enum(["json", "ics", "zwo", "tcx"]).default("json"),
    }),
    rawArgs,
  );
  const [pw] = await ctx.db.select().from(plannedWorkouts).where(and(eq(plannedWorkouts.userId, ctx.userId), eq(plannedWorkouts.id, plannedWorkoutId)));
  if (!pw) throw new AgentToolError(`Planned workout not found: ${plannedWorkoutId}`, 404, "NOT_FOUND");
  const steps = (pw.steps ?? []) as z.infer<typeof StepSchema>[];

  if (format === "json") {
    return { format, filename: `${pw.id}.json`, contentType: "application/json", content: JSON.stringify({ workout: pw }, null, 2) };
  }
  if (format === "ics") {
    const dt = pw.day.replaceAll("-", "");
    const startHour = pw.window === "morning" ? "080000" : pw.window === "midday" ? "120000" : pw.window === "evening" ? "180000" : "090000";
    const durMin = pw.targetDurationMin ?? 45;
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Pulse Health//MCP//EN",
      "BEGIN:VEVENT",
      `UID:${pw.id}@pulse`,
      `DTSTART:${dt}T${startHour}`,
      `DURATION:PT${durMin}M`,
      `SUMMARY:${pw.title}`,
      `DESCRIPTION:${(pw.fuelingNotes ?? `${pw.type} (${pw.priority})`).replace(/\n/g, "\\n")}`,
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    return { format, filename: `${pw.id}.ics`, contentType: "text/calendar", content: ics };
  }
  if (format === "zwo") {
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const body = steps
      .map((s) => {
        const dur = s.durationSec ?? 300;
        const pwr = s.kind === "warmup" || s.kind === "cooldown" ? 0.55 : s.kind === "recovery" ? 0.5 : 0.9;
        if (s.kind === "warmup") return `    <Warmup Duration="${dur}" PowerLow="0.45" PowerHigh="0.65"/>`;
        if (s.kind === "cooldown") return `    <Cooldown Duration="${dur}" PowerLow="0.60" PowerHigh="0.40"/>`;
        return `    <SteadyState Duration="${dur}" Power="${pwr}"/>`;
      })
      .join("\n");
    const zwo = `<workout_file>\n  <name>${esc(pw.title)}</name>\n  <sportType>${esc(pw.type)}</sportType>\n  <workout>\n${body}\n  </workout>\n</workout_file>`;
    return { format, filename: `${pw.id}.zwo`, contentType: "application/xml", content: zwo };
  }
  // TCX TrainingCenterDatabase workout XML
  const stepXml = steps
    .map((s, i) => `        <Step xsi:type="Step_t"><StepId>${i + 1}</StepId><Duration xsi:type="Time_t"><Seconds>${s.durationSec ?? 300}</Seconds></Duration><Intensity>${s.kind === "work" ? "Active" : "Resting"}</Intensity><Target xsi:type="None_t"/></Step>`)
    .join("\n");
  const tcx = `<?xml version="1.0" encoding="UTF-8"?>\n<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">\n  <Workouts>\n    <Workout Sport="${pw.type === "running" ? "Running" : pw.type === "cycling" ? "Biking" : "Other"}">\n      <Name>${pw.title.slice(0, 15)}</Name>\n${stepXml}\n    </Workout>\n  </Workouts>\n</TrainingCenterDatabase>`;
  return { format, filename: `${pw.id}.tcx`, contentType: "application/vnd.garmin.tcx+xml", content: tcx };
}
