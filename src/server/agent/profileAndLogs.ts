// Pillar 4: Profile training params, journal read/write, injury tracker, saved reports,
// enhanced sleep & sync status, and list/delete/idempotency for personal log_* entries.
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { z } from "zod";
import { listUserApiTokens } from "../apiTokens";
import { sleepDigest } from "../coach/tools";
import {
  bloodPressureReadings,
  dailyMetrics,
  exercises,
  injuries,
  intradayBiometrics,
  journalEntries,
  journalNotes,
  journalTags,
  loggedEntries,
  savedReports,
  sleepSessions,
} from "../db/schema";
import { CustomHrZonesSchema, saveProfile } from "../profile";
import { todayOf, type QueryCtx } from "../queries/common";
import { getSettings } from "../queries/settings";
import { addDays } from "../time";
import { AgentToolError, parseArgs, percentile, recordMutation, round, tsPair, withIdempotency } from "./common";

export async function handleUpdateProfileTrainingParams(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      maxHr: z.number().int().min(100).max(240).nullable().optional(),
      lthr: z.number().int().min(100).max(220).nullable().optional(),
      customHrZones: CustomHrZonesSchema.nullable().optional(),
      hrZoneMethod: z.enum(["hrr", "hrmax", "lthr", "custom"]).optional(),
      rhrBaselinePolicy: z.enum(["rolling_7d", "rolling_30d", "manual"]).optional(),
      manualRhr: z.number().int().min(30).max(120).nullable().optional(),
      excludeTaggedDays: z.boolean().optional(),
      bpGuideline: z.enum(["aha", "esh"]).optional(),
      reason: z.string().max(300).optional(),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  return withIdempotency(ctx, "update_profile_training_params", input.idempotencyKey, async () => {
    const p = ctx.profile;
    const before = {
      maxHr: p.maxHrSource === "set" ? p.maxHr : null,
      lthr: p.lthr ?? null,
      customHrZones: p.customHrZones,
      hrZoneMethod: p.hrZoneMethod ?? "hrr",
      rhrBaselinePolicy: p.rhrBaselinePolicy ?? "rolling_30d",
      manualRhr: p.manualRhr ?? null,
      excludeTaggedDays: p.excludeTaggedDays,
      bpGuideline: p.bpGuideline,
    };
    const next = {
      birthDate: p.birthDate,
      sex: p.sex,
      maxHr: input.maxHr !== undefined ? input.maxHr : before.maxHr,
      heightCm: p.heightCm,
      timeZone: p.timeZone,
      timeFormat: p.timeFormat,
      bpGuideline: input.bpGuideline ?? before.bpGuideline,
      excludeTaggedDays: input.excludeTaggedDays ?? before.excludeTaggedDays,
      customHrZones: input.customHrZones !== undefined ? input.customHrZones : before.customHrZones,
      lthr: input.lthr !== undefined ? input.lthr : before.lthr,
      hrZoneMethod: input.hrZoneMethod ?? before.hrZoneMethod,
      rhrBaselinePolicy: input.rhrBaselinePolicy ?? before.rhrBaselinePolicy,
      manualRhr: input.manualRhr !== undefined ? input.manualRhr : before.manualRhr,
    };
    const recomputed = await saveProfile(ctx.db, ctx.userId, next);
    const mutationId = await recordMutation(ctx, {
      tool: "update_profile_training_params",
      entityType: "profile",
      entityId: String(ctx.userId),
      before,
      after: next,
      reason: input.reason,
    });
    return { updated: true, markedForRecompute: recomputed, profile: next, mutationId };
  });
}

export async function handleUpsertJournalEntry(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      day: z.iso.date().optional(),
      tags: z
        .array(
          z.object({
            tag: z.string().min(1).max(60),
            value: z.number().int().min(0).max(10_000).default(1),
            detail: z.number().int().min(0).max(10_000).nullable().optional(),
          }),
        )
        .default([]),
      note: z.string().max(4000).nullable().optional(),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  return withIdempotency(ctx, "log_journal_entry", input.idempotencyKey, async () => {
    const day = input.day ?? todayOf(ctx);
    for (const t of input.tags) {
      const slug = t.tag.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_");
      await ctx.db
        .insert(journalTags)
        .values({ userId: ctx.userId, tag: slug, label: t.tag.replace(/_/g, " "), isDefault: false })
        .onConflictDoNothing();
      await ctx.db
        .insert(journalEntries)
        .values({ userId: ctx.userId, day, tag: slug, value: t.value, detail: t.detail ?? null })
        .onConflictDoUpdate({
          target: [journalEntries.userId, journalEntries.day, journalEntries.tag],
          set: { value: t.value, detail: t.detail ?? null },
        });
    }
    if (input.note !== undefined) {
      if (input.note === null || input.note.trim() === "") {
        await ctx.db.delete(journalNotes).where(and(eq(journalNotes.userId, ctx.userId), eq(journalNotes.day, day)));
      } else {
        await ctx.db
          .insert(journalNotes)
          .values({ userId: ctx.userId, day, text: input.note.trim() })
          .onConflictDoUpdate({
            target: [journalNotes.userId, journalNotes.day],
            set: { text: input.note.trim() },
          });
      }
    }
    return { saved: true, day, tagsCount: input.tags.length, noteUpdated: input.note !== undefined };
  });
}

export async function handleDeleteJournalEntry(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      day: z.iso.date(),
      tag: z.string().min(1).max(60).optional(),
      deleteNote: z.boolean().default(false),
      dryRun: z.boolean().default(true),
    }),
    rawArgs,
  );
  if (input.dryRun) return { dryRun: true, wouldDelete: { day: input.day, tag: input.tag ?? null, deleteNote: input.deleteNote } };
  let deletedTags = 0;
  if (input.tag) {
    const res = await ctx.db
      .delete(journalEntries)
      .where(and(eq(journalEntries.userId, ctx.userId), eq(journalEntries.day, input.day), eq(journalEntries.tag, input.tag)))
      .returning({ tag: journalEntries.tag });
    deletedTags = res.length;
  }
  let noteDeleted = false;
  if (input.deleteNote) {
    const res = await ctx.db
      .delete(journalNotes)
      .where(and(eq(journalNotes.userId, ctx.userId), eq(journalNotes.day, input.day)))
      .returning({ day: journalNotes.day });
    noteDeleted = res.length > 0;
  }
  return { deleted: deletedTags > 0 || noteDeleted, deletedTags, noteDeleted };
}

export async function handleUpsertInjury(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      id: z.string().min(1).max(100).optional(),
      area: z.string().min(1).max(60),
      severity: z.number().int().min(1).max(10),
      onsetDay: z.iso.date(),
      status: z.enum(["active", "recovering", "resolved"]).default("active"),
      painTriggers: z.array(z.string().max(80)).default([]),
      loadRestrictions: z.array(z.string().max(120)).default([]),
      notes: z.string().max(1000).nullable().optional(),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  return withIdempotency(ctx, "upsert_injury", input.idempotencyKey, async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const id = input.id ?? `inj_${randomUUID().slice(0, 12)}`;
    const [before] = await ctx.db.select().from(injuries).where(and(eq(injuries.userId, ctx.userId), eq(injuries.id, id)));
    const row = {
      userId: ctx.userId,
      id,
      area: input.area.trim(),
      severity: input.severity,
      onsetDay: input.onsetDay,
      status: input.status,
      painTriggers: input.painTriggers,
      loadRestrictions: input.loadRestrictions,
      notes: input.notes ?? null,
      createdAt: before?.createdAt ?? nowS,
      updatedAt: nowS,
    };
    await ctx.db.insert(injuries).values(row).onConflictDoUpdate({ target: [injuries.userId, injuries.id], set: row });
    const mutationId = await recordMutation(ctx, { tool: "upsert_injury", entityType: "injury", entityId: id, before: before ?? null, after: row });
    return { injury: row, mutationId };
  });
}

export async function handleListInjuries(rawArgs: unknown, ctx: QueryCtx) {
  const { status } = parseArgs(z.object({ status: z.enum(["active", "recovering", "resolved"]).optional() }), rawArgs);
  const rows = await ctx.db
    .select()
    .from(injuries)
    .where(status ? and(eq(injuries.userId, ctx.userId), eq(injuries.status, status)) : eq(injuries.userId, ctx.userId))
    .orderBy(desc(injuries.updatedAt));
  return { count: rows.length, injuries: rows };
}

export async function handleSaveReport(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      id: z.string().min(1).max(100).optional(),
      kind: z.enum(["workout_review", "week", "month", "block", "custom"]).default("custom"),
      title: z.string().min(1).max(160),
      periodStart: z.iso.date(),
      periodEnd: z.iso.date(),
      linkedActivityIds: z.array(z.string()).default([]),
      linkedPlanId: z.string().nullable().optional(),
      markdown: z.string().min(1).max(100_000),
      structuredSummary: z.record(z.string(), z.unknown()).default({}),
      idempotencyKey: z.string().max(120).optional(),
    }),
    rawArgs,
  );
  return withIdempotency(ctx, "save_report", input.idempotencyKey, async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const id = input.id ?? `rep_${randomUUID().slice(0, 12)}`;
    const [before] = await ctx.db.select().from(savedReports).where(and(eq(savedReports.userId, ctx.userId), eq(savedReports.id, id)));
    const row = {
      userId: ctx.userId,
      id,
      kind: input.kind,
      title: input.title.trim(),
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      linkedActivityIds: input.linkedActivityIds,
      linkedPlanId: input.linkedPlanId ?? null,
      markdown: input.markdown,
      structuredSummary: input.structuredSummary,
      createdAt: before?.createdAt ?? nowS,
      updatedAt: nowS,
    };
    await ctx.db.insert(savedReports).values(row).onConflictDoUpdate({ target: [savedReports.userId, savedReports.id], set: row });
    const mutationId = await recordMutation(ctx, { tool: "save_report", entityType: "saved_report", entityId: id, before: before ?? null, after: row });
    return { report: { id: row.id, kind: row.kind, title: row.title, periodStart: row.periodStart, periodEnd: row.periodEnd, updatedAt: row.updatedAt }, mutationId };
  });
}

export async function handleListReports(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      kind: z.enum(["workout_review", "week", "month", "block", "custom"]).optional(),
      limit: z.number().int().min(1).max(100).default(30),
    }),
    rawArgs,
  );
  const rows = await ctx.db
    .select({
      id: savedReports.id,
      kind: savedReports.kind,
      title: savedReports.title,
      periodStart: savedReports.periodStart,
      periodEnd: savedReports.periodEnd,
      linkedActivityIds: savedReports.linkedActivityIds,
      linkedPlanId: savedReports.linkedPlanId,
      structuredSummary: savedReports.structuredSummary,
      updatedAt: savedReports.updatedAt,
    })
    .from(savedReports)
    .where(input.kind ? and(eq(savedReports.userId, ctx.userId), eq(savedReports.kind, input.kind)) : eq(savedReports.userId, ctx.userId))
    .orderBy(desc(savedReports.periodEnd))
    .limit(input.limit);
  return { count: rows.length, reports: rows };
}

export async function handleGetSavedReport(rawArgs: unknown, ctx: QueryCtx) {
  const { id } = parseArgs(z.object({ id: z.string().min(1).max(100) }), rawArgs);
  const [row] = await ctx.db.select().from(savedReports).where(and(eq(savedReports.userId, ctx.userId), eq(savedReports.id, id)));
  if (!row) throw new AgentToolError(`Report not found: ${id}`, 404, "NOT_FOUND");
  return { report: row };
}

export async function handleGetSleepEnhanced(rawArgs: unknown, ctx: QueryCtx) {
  const { day } = parseArgs(z.object({ day: z.iso.date().optional() }), rawArgs);
  const d = day ?? todayOf(ctx);
  const [digest, sessRows, spo2Rows] = await Promise.all([
    sleepDigest(ctx, d),
    ctx.db.select().from(sleepSessions).where(and(eq(sleepSessions.userId, ctx.userId), eq(sleepSessions.day, d), eq(sleepSessions.isMain, true))),
    ctx.db
      .select()
      .from(intradayBiometrics)
      .where(and(eq(intradayBiometrics.userId, ctx.userId), eq(intradayBiometrics.day, d), eq(intradayBiometrics.type, "spo2_intraday"))),
  ]);
  const main = sessRows[0] ?? null;
  const rawSpo2 = spo2Rows[0]?.data as { points?: Record<string, unknown>[] } | unknown[] | undefined;
  const pts = Array.isArray(rawSpo2) ? rawSpo2 : (rawSpo2?.points ?? []);
  const vals = pts
    .map((p) => (typeof p === "number" ? p : ((p as Record<string, unknown>)?.value ?? (p as Record<string, unknown>)?.percentage ?? (p as Record<string, unknown>)?.v)))
    .filter((v): v is number => typeof v === "number" && v >= 50 && v <= 100)
    .sort((a, b) => a - b);
  return {
    ...digest,
    timezone: ctx.timeZone,
    bedAtLocal: main ? tsPair(main.startTs, ctx.timeZone) : null,
    wakeAtLocal: main ? tsPair(main.endTs, ctx.timeZone) : null,
    spo2Filtered: vals.length
      ? {
          count: vals.length,
          spo2Min: round(vals[0], 1),
          spo2P5: round(percentile(vals, 0.05)!, 1),
          spo2Below92Count: vals.filter((v) => v < 92).length,
          spo2Below90Count: vals.filter((v) => v < 90).length,
          artifactAdjustedCount: pts.length - vals.length,
          desatEvents: [],
        }
      : null,
  };
}

export async function handleGetSyncStatusEnhanced(rawArgs: unknown, ctx: QueryCtx) {
  const { includeRevoked } = parseArgs(z.object({ includeRevoked: z.boolean().default(false) }), rawArgs);
  const [settings, tokens, lastEx, lastSleep, lastDm, lastBp] = await Promise.all([
    getSettings(ctx),
    listUserApiTokens(ctx.db, ctx.userId),
    ctx.db.select({ ts: exercises.startTs }).from(exercises).where(eq(exercises.userId, ctx.userId)).orderBy(desc(exercises.startTs)).limit(1),
    ctx.db.select({ ts: sleepSessions.endTs }).from(sleepSessions).where(eq(sleepSessions.userId, ctx.userId)).orderBy(desc(sleepSessions.endTs)).limit(1),
    ctx.db.select({ day: dailyMetrics.day }).from(dailyMetrics).where(eq(dailyMetrics.userId, ctx.userId)).orderBy(desc(dailyMetrics.day)).limit(1),
    ctx.db.select({ ts: bloodPressureReadings.measuredAt }).from(bloodPressureReadings).where(eq(bloodPressureReadings.userId, ctx.userId)).orderBy(desc(bloodPressureReadings.measuredAt)).limit(1),
  ]);
  const filteredTokens = includeRevoked ? tokens : tokens.filter((t) => t.revokedAt === null);
  return {
    source: settings.source,
    sync: settings.sync,
    import: settings.import,
    lastDataPointAt: {
      exercise: tsPair(lastEx[0]?.ts ?? null, ctx.timeZone),
      sleep: tsPair(lastSleep[0]?.ts ?? null, ctx.timeZone),
      dailyMetricsDay: lastDm[0]?.day ?? null,
      bloodPressure: tsPair(lastBp[0]?.ts ?? null, ctx.timeZone),
    },
    tokens: filteredTokens.map((t) => ({
      id: t.id,
      name: t.name,
      prefix: t.tokenPrefix,
      lastUsedAt: t.lastUsedAt,
      createdAt: t.createdAt,
      revoked: t.revokedAt !== null,
    })),
  };
}

export async function handleListLoggedEntries(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      kind: z.enum(["water", "food", "weight", "mood", "symptoms", "blood_pressure"]),
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
      limit: z.number().int().min(1).max(200).default(50),
    }),
    rawArgs,
  );
  const to = input.to ?? todayOf(ctx);
  const from = input.from ?? addDays(to, -13);
  if (input.kind === "blood_pressure") {
    const rows = await ctx.db
      .select()
      .from(bloodPressureReadings)
      .where(and(eq(bloodPressureReadings.userId, ctx.userId), gte(bloodPressureReadings.day, from), lte(bloodPressureReadings.day, to)))
      .orderBy(desc(bloodPressureReadings.measuredAt))
      .limit(input.limit);
    return { kind: input.kind, count: rows.length, entries: rows.map((r) => ({ ...r, at: tsPair(r.measuredAt, ctx.timeZone) })) };
  }
  const typeMap = { water: "hydration-log", food: "nutrition-log", weight: "weight", mood: "mood", symptoms: "symptoms" } as const;
  const rows = await ctx.db
    .select()
    .from(loggedEntries)
    .where(and(eq(loggedEntries.userId, ctx.userId), eq(loggedEntries.type, typeMap[input.kind]), gte(loggedEntries.day, from), lte(loggedEntries.day, to)))
    .orderBy(desc(loggedEntries.ts))
    .limit(input.limit);
  return { kind: input.kind, count: rows.length, entries: rows.map((r) => ({ ...r, at: tsPair(r.ts, ctx.timeZone) })) };
}

export async function handleDeleteLoggedEntry(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      kind: z.enum(["water", "food", "weight", "mood", "symptoms", "blood_pressure"]),
      id: z.string().min(1).max(120),
      dryRun: z.boolean().default(true),
    }),
    rawArgs,
  );
  if (input.kind === "blood_pressure") {
    const numId = Number(input.id);
    if (!Number.isInteger(numId) || numId <= 0) throw new AgentToolError("Invalid blood_pressure id", 400, "VALIDATION_ERROR");
    const [row] = await ctx.db
      .select()
      .from(bloodPressureReadings)
      .where(and(eq(bloodPressureReadings.userId, ctx.userId), eq(bloodPressureReadings.id, numId)));
    if (!row) throw new AgentToolError("Blood pressure reading not found", 404, "NOT_FOUND");
    if (row.source === "health_connect") throw new AgentToolError("Health Connect raw records are read-only", 400, "READ_ONLY_RAW");
    if (input.dryRun) return { dryRun: true, wouldDelete: row };
    await ctx.db.delete(bloodPressureReadings).where(and(eq(bloodPressureReadings.userId, ctx.userId), eq(bloodPressureReadings.id, numId)));
    await recordMutation(ctx, { tool: "delete_logged_entry", entityType: "blood_pressure", entityId: String(numId), before: row, after: null });
    return { deleted: true, id: input.id };
  }
  const [row] = await ctx.db.select().from(loggedEntries).where(and(eq(loggedEntries.userId, ctx.userId), eq(loggedEntries.id, input.id)));
  if (!row) throw new AgentToolError("Entry not found", 404, "NOT_FOUND");
  if (row.source !== "pulse") throw new AgentToolError("Synced raw entries are read-only", 400, "READ_ONLY_RAW");
  if (input.dryRun) return { dryRun: true, wouldDelete: row };
  await ctx.db.delete(loggedEntries).where(and(eq(loggedEntries.userId, ctx.userId), eq(loggedEntries.id, input.id)));
  await recordMutation(ctx, { tool: "delete_logged_entry", entityType: "logged_entry", entityId: input.id, before: row, after: null });
  return { deleted: true, id: input.id };
}
