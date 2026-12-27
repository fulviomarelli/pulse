// MCP handlers for Pulse Age v2 12-week What-If simulation & CKM blood lab biomarkers.
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { z } from "zod";
import { computeDerivedLabs, evaluateCkmProfile } from "@/core/algorithms/ckm";
import { simulateHealthAge, type WhatIfLeverKey } from "@/core/algorithms/healthspan";
import { labResults } from "../db/schema";
import { todayOf, type QueryCtx } from "../queries/common";
import { getLatestLabRow, loadHealthspanDays } from "../queries/health";
import { fractionalYears } from "../time";
import { AgentToolError, parseArgs, recordMutation, tsPair, withIdempotency } from "./common";

const DayOpt = z.iso.date().optional();

const SimulateInput = z.object({
  day: DayOpt,
  overrides: z
    .object({
      steps: z.number().min(0).max(50000).optional(),
      azm: z.number().min(0).max(2000).optional(),
      sleepHours: z.number().min(3).max(12).optional(),
      restingHr: z.number().min(35).max(130).optional(),
      bloodPressure: z.number().min(70).max(240).optional(),
      vo2max: z.number().min(10).max(95).optional(),
      strength: z.number().min(0).max(1000).optional(),
    })
    .optional(),
});

export async function handleSimulateHealthAge(ctx: QueryCtx, rawArgs: unknown) {
  const input = parseArgs(SimulateInput, rawArgs);
  const asOf = input.day ?? todayOf(ctx);
  const days = await loadHealthspanDays(ctx, asOf);
  const age = fractionalYears(ctx.profile.birthDate, asOf);
  const ov = (input.overrides ?? {}) as Partial<Record<WhatIfLeverKey, number>>;
  const sim = simulateHealthAge(days, { age, sex: ctx.profile.sex, heightCm: ctx.profile.heightCm ?? null }, asOf, ov);
  if (!sim) {
    throw new AgentToolError("Insufficient core wearable data (need ≥3 of sleep, RHR, AZM, steps).", 400, "VALIDATION_ERROR");
  }
  return {
    asOf,
    chronologicalAge: Math.round(age * 10) / 10,
    currentPulseAge: Math.round(sim.currentPulseAge * 10) / 10,
    currentDeltaYears: Math.round(sim.currentDeltaYears * 10) / 10,
    projectedPulseAge: Math.round(sim.projectedPulseAge * 10) / 10,
    deltaFromCurrent: Math.round(sim.deltaFromCurrent * 10) / 10,
    feasibility: sim.feasibility,
    vo2maxSource: sim.vo2maxSource,
    appliedOverrides: ov,
    baseline: sim.summary,
    historicalStats: sim.stats,
    pathways: sim.pathways.map((p) => ({
      ...p,
      projectedPulseAge: Math.round(p.projectedPulseAge * 10) / 10,
      deltaFromCurrent: Math.round(p.deltaFromCurrent * 10) / 10,
    })),
  };
}

export async function handleGetCkmProfile(ctx: QueryCtx, rawArgs: unknown) {
  const input = parseArgs(z.object({ day: DayOpt }), rawArgs);
  const asOf = input.day ?? todayOf(ctx);
  const latest = await getLatestLabRow(ctx, asOf);
  const ckm = evaluateCkmProfile(
    latest
      ? { day: latest.day, cholHdlRatio: latest.cholHdlRatio, egfr: latest.egfr, homaIr: latest.homaIr }
      : null,
  );
  return {
    asOf,
    latestLab: latest
      ? {
          id: latest.id,
          day: latest.day,
          measuredAt: tsPair(latest.measuredAt, ctx.timeZone),
          totalCholMgDl: latest.totalCholMgDl,
          hdlMgDl: latest.hdlMgDl,
          cholHdlRatio: latest.cholHdlRatio,
          egfr: latest.egfr,
          fastingGlucoseMgDl: latest.fastingGlucoseMgDl,
          fastingInsulinUiuMl: latest.fastingInsulinUiuMl,
          homaIr: latest.homaIr,
          hbA1cPct: latest.hbA1cPct,
          ldlMgDl: latest.ldlMgDl,
          triglyceridesMgDl: latest.triglyceridesMgDl,
          apoBMgDl: latest.apoBMgDl,
          notes: latest.notes,
        }
      : null,
    profile: ckm,
  };
}

const LogLabInput = z.object({
  day: DayOpt,
  totalCholMgDl: z.number().positive().max(1000).nullable().optional(),
  hdlMgDl: z.number().positive().max(300).nullable().optional(),
  cholHdlRatio: z.number().positive().max(30).nullable().optional(),
  egfr: z.number().positive().max(250).nullable().optional(),
  fastingGlucoseMgDl: z.number().positive().max(800).nullable().optional(),
  fastingInsulinUiuMl: z.number().positive().max(500).nullable().optional(),
  homaIr: z.number().positive().max(50).nullable().optional(),
  hbA1cPct: z.number().positive().max(25).nullable().optional(),
  ldlMgDl: z.number().positive().max(800).nullable().optional(),
  triglyceridesMgDl: z.number().positive().max(3000).nullable().optional(),
  apoBMgDl: z.number().positive().max(500).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  reason: z.string().max(300).optional(),
  idempotencyKey: z.string().max(120).optional(),
});

export async function handleLogLabResult(ctx: QueryCtx, rawArgs: unknown) {
  const input = parseArgs(LogLabInput, rawArgs);
  return withIdempotency(ctx, "log_lab_result", input.idempotencyKey, async () => {
    const { cholHdlRatio, homaIr } = computeDerivedLabs(input);
    if (
      cholHdlRatio == null &&
      input.egfr == null &&
      homaIr == null &&
      input.hbA1cPct == null &&
      input.apoBMgDl == null &&
      input.ldlMgDl == null
    ) {
      throw new AgentToolError("Provide at least one biomarker value.", 400, "VALIDATION_ERROR");
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const day = input.day ?? todayOf(ctx);
    const [row] = await ctx.db
      .insert(labResults)
      .values({
        userId: ctx.userId,
        day,
        measuredAt: nowSec,
        totalCholMgDl: input.totalCholMgDl ?? null,
        hdlMgDl: input.hdlMgDl ?? null,
        cholHdlRatio,
        egfr: input.egfr ?? null,
        fastingGlucoseMgDl: input.fastingGlucoseMgDl ?? null,
        fastingInsulinUiuMl: input.fastingInsulinUiuMl ?? null,
        homaIr,
        hbA1cPct: input.hbA1cPct ?? null,
        ldlMgDl: input.ldlMgDl ?? null,
        triglyceridesMgDl: input.triglyceridesMgDl ?? null,
        apoBMgDl: input.apoBMgDl ?? null,
        notes: input.notes ?? null,
        source: "mcp",
        createdAt: nowSec,
      })
      .returning();

    const mutationId = await recordMutation(ctx, {
      tool: "log_lab_result",
      entityType: "lab_result",
      entityId: String(row.id),
      before: null,
      after: row,
      reason: input.reason ?? "Logged CKM lab panel via MCP",
    });

    return {
      mutationId,
      lab: { ...row, measuredAt: tsPair(row.measuredAt, ctx.timeZone) },
      ckm: evaluateCkmProfile({ day: row.day, cholHdlRatio: row.cholHdlRatio, egfr: row.egfr, homaIr: row.homaIr }),
    };
  });
}

export async function handleListLabResults(ctx: QueryCtx, rawArgs: unknown) {
  const input = parseArgs(
    z.object({ from: DayOpt, to: DayOpt, limit: z.number().int().min(1).max(100).optional() }),
    rawArgs,
  );
  const conds = [eq(labResults.userId, ctx.userId)];
  if (input.from) conds.push(gte(labResults.day, input.from));
  if (input.to) conds.push(lte(labResults.day, input.to));
  const rows = await ctx.db
    .select()
    .from(labResults)
    .where(and(...conds))
    .orderBy(desc(labResults.day), desc(labResults.measuredAt))
    .limit(input.limit ?? 20);
  return {
    count: rows.length,
    items: rows.map((r) => ({ ...r, measuredAt: tsPair(r.measuredAt, ctx.timeZone) })),
  };
}

export async function handleDeleteLabResult(ctx: QueryCtx, rawArgs: unknown) {
  const input = parseArgs(
    z.object({
      id: z.number().int().positive(),
      dryRun: z.boolean().optional(),
      reason: z.string().max(300).optional(),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  const dryRun = input.dryRun ?? true;
  const [existing] = await ctx.db
    .select()
    .from(labResults)
    .where(and(eq(labResults.userId, ctx.userId), eq(labResults.id, input.id)));
  if (!existing) throw new AgentToolError(`Lab result ${input.id} not found`, 404, "NOT_FOUND");
  if (dryRun) {
    return { dryRun: true, wouldDelete: { ...existing, measuredAt: tsPair(existing.measuredAt, ctx.timeZone) } };
  }
  return withIdempotency(ctx, "delete_lab_result", input.idempotencyKey, async () => {
    await ctx.db.delete(labResults).where(and(eq(labResults.userId, ctx.userId), eq(labResults.id, input.id)));
    const mutationId = await recordMutation(ctx, {
      tool: "delete_lab_result",
      entityType: "lab_result",
      entityId: String(input.id),
      before: existing,
      after: null,
      reason: input.reason ?? "Deleted lab result via MCP",
    });
    return { dryRun: false, deleted: true, id: input.id, mutationId };
  });
}
