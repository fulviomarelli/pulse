// Pillar 2: Deep workout analysis, interval detection, activity comparison,
// filtered/paginated activities, windowed intraday biometrics, and extended 365d trends.
import { gunzipSync } from "node:zlib";
import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import { toStrainScale } from "@/core/scoring/strain";
import { SCORING_VERSION } from "../pipeline/types";
import {
  activityOverrides,
  dailyMetrics,
  dailyScores,
  exercises,
  exerciseTelemetry,
  healthRecords,
  intradayBiometrics,
  intradaySeries,
  plannedWorkouts,
} from "../db/schema";
import { num } from "../coach/tools";
import { firstDay, loadDays, meanSd, todayOf, type QueryCtx } from "../queries/common";
import { getActivity } from "../queries/activity";
import { TREND_METRICS, type TrendMetricKey } from "../queries/trends";
import { readHr } from "../samples";
import { addDays, daysBetween, wall } from "../time";
import { AgentToolError, isoWeekKey, overlapRatio, parseArgs, percentile, round, tsPair } from "./common";

function parseJsonGz<T>(buf: Buffer | null): T | null {
  if (!buf) return null;
  try {
    return JSON.parse(gunzipSync(buf).toString("utf8")) as T;
  } catch {
    return null;
  }
}

function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function hrAtOffset(samples: { ts: number; bpm: number }[], targetTs: number, toleranceS = 20): number | null {
  let best: { dt: number; bpm: number } | null = null;
  for (const s of samples) {
    const dt = Math.abs(s.ts - targetTs);
    if (dt <= toleranceS && (!best || dt < best.dt)) best = { dt, bpm: s.bpm };
  }
  return best?.bpm ?? null;
}

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function computeZoneBounds(ctx: QueryCtx, rhrUsed: number): { method: string; bounds: number[] } {
  const maxHr = ctx.profile.maxHr;
  if (ctx.profile.customHrZones?.length === 5) return { method: "custom", bounds: ctx.profile.customHrZones };
  if (ctx.profile.hrZoneMethod === "lthr" && ctx.profile.lthr) {
    const lt = ctx.profile.lthr;
    return { method: "lthr", bounds: [Math.round(lt * 0.65), Math.round(lt * 0.8), Math.round(lt * 0.89), Math.round(lt * 0.95), lt] };
  }
  if (ctx.profile.hrZoneMethod === "hrmax") {
    return { method: "hrmax", bounds: [0.5, 0.6, 0.7, 0.8, 0.9].map((p) => Math.round(maxHr * p)) };
  }
  const hrr = Math.max(40, maxHr - rhrUsed);
  return { method: "hrr", bounds: [0.5, 0.6, 0.7, 0.8, 0.9].map((p) => Math.round(rhrUsed + hrr * p)) };
}

export async function handleGetActivitiesEnhanced(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      days: z.number().int().min(1).max(365).optional(),
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
      type: z.array(z.string()).optional(),
      source: z.array(z.string()).optional(),
      minStrain: z.number().min(0).max(21).optional(),
      includeHidden: z.boolean().default(false),
      deduplicated: z.boolean().default(true),
      limit: z.number().int().min(1).max(100).default(30),
      cursor: z.string().optional(),
      sort: z.enum(["date_desc", "date_asc", "strain_desc", "duration_desc"]).default("date_desc"),
    }),
    rawArgs,
  );
  const today = todayOf(ctx);
  const end = input.to && input.to <= today ? input.to : today;
  const start = input.from ?? addDays(end, -((input.days ?? 14) - 1));

  const [exRows, ovRows, dayMap] = await Promise.all([
    ctx.db
      .select()
      .from(exercises)
      .where(and(eq(exercises.userId, ctx.userId), gte(exercises.day, start), lte(exercises.day, end))),
    ctx.db.select().from(activityOverrides).where(eq(activityOverrides.userId, ctx.userId)),
    loadDays(ctx, start, end),
  ]);
  const ovMap = new Map(ovRows.map((o) => [o.activityId, o]));

  let items = exRows.map((e) => {
    const ov = ovMap.get(e.id);
    const actScore = dayMap.get(e.day)?.activities.find((a) => a.id === e.id);
    const strainVal = actScore?.effort != null ? round(toStrainScale(actScore.effort), 1) : null;
    const durationMin = Math.round((e.endTs - e.startTs) / 60);
    return {
      id: e.id,
      day: e.day,
      startAt: tsPair(e.startTs, ctx.timeZone),
      endAt: tsPair(e.endTs, ctx.timeZone),
      startTs: e.startTs,
      endTs: e.endTs,
      type: ov?.type ?? e.type,
      name: ov?.name ?? e.name ?? e.type,
      source: e.source,
      hcSource: e.hcSource,
      minutes: durationMin,
      distanceKm: e.distanceM == null ? null : round(e.distanceM / 1000, 2),
      calories: e.calories == null ? null : round(e.calories, 0),
      avgHrBpm: e.avgHrBpm == null ? null : round(e.avgHrBpm, 0),
      strain: strainVal,
      hidden: ov?.hidden ?? false,
      mergedInto: ov?.mergedInto ?? null,
      tags: ov?.tags ?? [],
      excludeFromLoad: ov?.excludeFromLoad ?? false,
    };
  });

  if (!input.includeHidden) items = items.filter((i) => !i.hidden);
  if (input.deduplicated) items = items.filter((i) => !i.mergedInto);
  if (input.type?.length) {
    const wanted = new Set(input.type.map((t) => t.toLowerCase()));
    items = items.filter((i) => wanted.has(i.type.toLowerCase()) || [...wanted].some((w) => i.type.toLowerCase().includes(w)));
  }
  if (input.source?.length) {
    const wanted = new Set(input.source.map((s) => s.toUpperCase()));
    items = items.filter((i) => wanted.has(i.source.toUpperCase()));
  }
  if (input.minStrain != null) items = items.filter((i) => i.strain != null && i.strain >= input.minStrain!);

  items.sort((a, b) => {
    if (input.sort === "date_asc") return a.startTs - b.startTs;
    if (input.sort === "strain_desc") return (b.strain ?? -1) - (a.strain ?? -1) || b.startTs - a.startTs;
    if (input.sort === "duration_desc") return b.minutes - a.minutes || b.startTs - a.startTs;
    return b.startTs - a.startTs;
  });

  const offset = input.cursor ? Math.max(0, parseInt(input.cursor, 10) || 0) : 0;
  const page = items.slice(offset, offset + input.limit).map(({ startTs: _s, endTs: _e, ...rest }) => rest);
  const nextCursor = offset + input.limit < items.length ? String(offset + input.limit) : null;

  return { start, end, total: items.length, nextCursor, workouts: page };
}

export async function handleGetActivityEnhanced(rawArgs: unknown, ctx: QueryCtx) {
  const { id } = parseArgs(z.object({ id: z.string().min(1).max(150) }), rawArgs);
  const [ex] = await ctx.db.select().from(exercises).where(and(eq(exercises.userId, ctx.userId), eq(exercises.id, id)));
  if (!ex) return { workout: null, reason: "no_data" as const };

  const [a, ovRows, telRows, hrSamples, postHr, dayExs, dayOvRows, dayRows] = await Promise.all([
    getActivity(id, ctx),
    ctx.db.select().from(activityOverrides).where(and(eq(activityOverrides.userId, ctx.userId), eq(activityOverrides.activityId, id))),
    ctx.db.select().from(exerciseTelemetry).where(and(eq(exerciseTelemetry.userId, ctx.userId), eq(exerciseTelemetry.exerciseId, id))),
    readHr(ctx.db, ctx.userId, ex.startTs, ex.endTs),
    readHr(ctx.db, ctx.userId, ex.endTs, ex.endTs + 900),
    ctx.db.select({ id: exercises.id, startTs: exercises.startTs, endTs: exercises.endTs }).from(exercises).where(and(eq(exercises.userId, ctx.userId), eq(exercises.day, ex.day))),
    ctx.db.select({ activityId: activityOverrides.activityId, hidden: activityOverrides.hidden, mergedInto: activityOverrides.mergedInto }).from(activityOverrides).where(eq(activityOverrides.userId, ctx.userId)),
    loadDays(ctx, addDays(ex.day, -30), ex.day),
  ]);

  const ov = ovRows[0] ?? null;
  const tel = telRows[0] ?? null;
  const dayOvMap = new Map(dayOvRows.map((r) => [r.activityId, r]));
  const hasDup = dayExs.some((o) => {
    if (o.id === ex.id) return false;
    const oOv = dayOvMap.get(o.id);
    if (oOv?.hidden || oOv?.mergedInto) return false;
    return overlapRatio(ex.startTs, ex.endTs, o.startTs, o.endTs) >= 0.6;
  });
  const durS = Math.max(1, ex.endTs - ex.startTs);
  const route = parseJsonGz<{ ts: number; lat: number; lng: number; altM?: number }[]>(tel?.routeGz ?? null);
  const hasGps = !!(route && route.length >= 2);
  const hrCoverage = hrSamples.length / Math.max(1, Math.floor(durS / 60));

  let dataQuality: "complete" | "no_gps" | "hr_only" | "low_sampling" | "duplicate_suspect" = "complete";
  if (hasDup && !ov?.mergedInto) dataQuality = "duplicate_suspect";
  else if (hrSamples.length > 0 && hrCoverage < 0.4) dataQuality = "low_sampling";
  else if (hrSamples.length > 0 && !ex.distanceM && !hasGps) dataQuality = "hr_only";
  else if (!hasGps) dataQuality = "no_gps";

  // RHR baseline used for zone basis
  const recentRhrs: number[] = [];
  for (let d = addDays(ex.day, -29); d <= ex.day; d = addDays(d, 1)) {
    const r = dayRows.get(d)?.metrics?.rhrBpm;
    if (r != null) recentRhrs.push(r);
  }
  const rhrUsed =
    ctx.profile.rhrBaselinePolicy === "manual" && ctx.profile.manualRhr
      ? ctx.profile.manualRhr
      : ctx.profile.rhrBaselinePolicy === "rolling_7d"
        ? round(mean(recentRhrs.slice(-7)) ?? ex.avgHrBpm ?? 60, 1)
        : round(mean(recentRhrs) ?? 60, 1);
  const zb = computeZoneBounds(ctx, rhrUsed);

  // HR recovery detail (30/60/120/180s + 5m/15m min)
  const hrStop = hrSamples.length ? hrSamples[hrSamples.length - 1].bpm : hrAtOffset(postHr, ex.endTs, 30);
  const dropAt = (sec: number) => {
    if (hrStop == null) return null;
    const post = hrAtOffset(postHr, ex.endTs + sec, 25);
    return post == null ? null : round(hrStop - post, 1);
  };
  const hr5m = postHr.filter((s) => s.ts <= ex.endTs + 300).map((s) => s.bpm);
  const hr15m = postHr.map((s) => s.bpm);
  const stressSeriesRow = await ctx.db
    .select({ data: intradaySeries.data })
    .from(intradaySeries)
    .where(and(eq(intradaySeries.userId, ctx.userId), eq(intradaySeries.day, ex.day), eq(intradaySeries.kind, "stress")));
  const stressPts = (stressSeriesRow[0]?.data as ({ ts?: number; t?: number; v?: number; value?: number } | null)[] | undefined) ?? [];
  const postStress = stressPts
    .filter((p): p is { ts?: number; t?: number; v?: number; value?: number } => {
      if (!p) return false;
      const ts = p.ts ?? p.t;
      return ts != null && ts >= ex.endTs && ts <= ex.endTs + 900;
    })
    .map((p) => p.v ?? p.value)
    .filter((v): v is number => typeof v === "number");

  // Aerobic metrics: cardiac drift + Banister TRIMP approximation
  const mid = ex.startTs + durS / 2;
  const firstHalfHr = mean(hrSamples.filter((s) => s.ts < mid).map((s) => s.bpm));
  const secondHalfHr = mean(hrSamples.filter((s) => s.ts >= mid).map((s) => s.bpm));
  const cardiacDriftPct = firstHalfHr && secondHalfHr ? round(((secondHalfHr - firstHalfHr) / firstHalfHr) * 100, 1) : null;
  const avgHr = mean(hrSamples.map((s) => s.bpm)) ?? ex.avgHrBpm;
  const hrrFrac = avgHr != null ? Math.max(0, Math.min(1, (avgHr - rhrUsed) / Math.max(30, ctx.profile.maxHr - rhrUsed))) : null;
  const kSex = ctx.profile.sex === "female" ? 1.67 : 1.92;
  const trimp = hrrFrac != null ? round((durS / 60) * hrrFrac * 0.64 * Math.exp(kSex * hrrFrac), 1) : null;
  const tssLike = hrrFrac != null ? round(((durS / 3600) * hrrFrac * hrrFrac) * 100, 1) : null;
  const epoc = trimp != null ? round(trimp * 0.9, 1) : null;

  // Splits per km from GPS route if available
  const splits: { km: number; durationSec: number; paceSecPerKm: number; avgHr: number | null }[] = [];
  if (hasGps && route) {
    let dist = 0;
    let kmIdx = 1;
    let splitStartTs = route[0].ts;
    for (let i = 1; i < route.length; i++) {
      dist += haversineM(route[i - 1].lat, route[i - 1].lng, route[i].lat, route[i].lng);
      if (dist >= kmIdx * 1000) {
        const dSec = Math.max(1, route[i].ts - splitStartTs);
        const segHr = mean(hrSamples.filter((s) => s.ts >= splitStartTs && s.ts <= route[i].ts).map((s) => s.bpm));
        splits.push({ km: kmIdx, durationSec: dSec, paceSecPerKm: dSec, avgHr: segHr == null ? null : round(segHr, 0) });
        splitStartTs = route[i].ts;
        kmIdx++;
      }
    }
  }

  return {
    workout: {
      id: ex.id,
      day: ex.day,
      type: ov?.type ?? ex.type,
      name: ov?.name ?? a?.name ?? ex.name ?? ex.type,
      startAtLocal: wall(ex.startTs, ctx.timeZone),
      endAtLocal: wall(ex.endTs, ctx.timeZone),
      startAt: tsPair(ex.startTs, ctx.timeZone),
      endAt: tsPair(ex.endTs, ctx.timeZone),
      timezone: ctx.timeZone,
      sourceApp: ex.source,
      device: ex.hcSource ? `${ex.source} + ${ex.hcSource}` : ex.source,
      dataQuality,
      minutes: Math.round(durS / 60),
      distanceKm: ex.distanceM == null ? null : round(ex.distanceM / 1000, 2),
      calories: ex.calories == null ? null : round(ex.calories, 0),
      strain: a ? num(a.strain, 1) : null,
      stats: a?.stats.map((v) => ({ label: v.label, unit: v.unit ?? null, ...num(v.metric, 1), baseline: v.average })) ?? [],
      zones: a?.zones ?? null,
      zoneNote: a?.zoneNote ?? null,
      zoneBasis: {
        method: zb.method,
        boundsBpm: zb.bounds,
        rhrUsed,
        maxHrUsed: ctx.profile.maxHr,
        configVersion: SCORING_VERSION,
        window: "activity",
      },
      hrRecovery: a?.hrr ?? null,
      hrRecoveryDetail: {
        hrAtStop: hrStop == null ? null : round(hrStop, 0),
        hrr30s: dropAt(30),
        hrr60s: dropAt(60),
        hrr120s: dropAt(120),
        hrr180s: dropAt(180),
        postStopStressAvg: postStress.length ? round(mean(postStress)!, 1) : null,
        minHr5mPost: hr5m.length ? round(Math.min(...hr5m), 0) : null,
        minHr15mPost: hr15m.length ? round(Math.min(...hr15m), 0) : null,
        baselineComparison: a?.hrr ?? null,
      },
      aerobicMetrics: {
        cardiacDriftPct,
        paceHrDecouplingPct: null,
        avgHrWorkBlocks: avgHr == null ? null : round(avgHr, 1),
        trimp,
        epoc,
        tssLike,
      },
      trainingEffect: a?.trainingEffect ?? null,
      splits,
      insight: a?.insight ?? null,
      override: ov ?? null,
    },
    reason: null,
  };
}

export async function handleAnalyzeIntervals(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      activityId: z.string().min(1).max(150),
      plannedWorkoutId: z.string().max(100).optional(),
      mode: z.enum(["auto", "planned", "manual"]).default("auto"),
      workThresholdBpm: z.number().min(80).max(220).optional(),
      recoveryGateBpm: z.number().min(60).max(200).optional(),
      manualBlocks: z
        .array(
          z.object({
            kind: z.enum(["warmup", "work", "recovery", "cooldown"]),
            startOffsetSec: z.number().int().min(0),
            endOffsetSec: z.number().int().min(1),
            targetLow: z.number().optional(),
            targetHigh: z.number().optional(),
          }),
        )
        .optional(),
    }),
    rawArgs,
  );
  const [ex] = await ctx.db.select().from(exercises).where(and(eq(exercises.userId, ctx.userId), eq(exercises.id, input.activityId)));
  if (!ex) throw new AgentToolError(`Activity not found: ${input.activityId}`, 404, "NOT_FOUND");
  const samples = await readHr(ctx.db, ctx.userId, ex.startTs, ex.endTs);
  if (samples.length < 2) return { activityId: ex.id, blocks: [], recoveries: [], outOfPlanBlocks: [], adherenceScore: null, deviations: ["insufficient_hr_data"] };

  const threshold = input.workThresholdBpm ?? Math.round(ctx.profile.maxHr * 0.82);
  const gateBpm = input.recoveryGateBpm ?? Math.round(ctx.profile.maxHr * 0.72);
  let plannedSteps: { kind: string; durationSec?: number; repeat?: number; targetLow?: number; targetHigh?: number; gateCondition?: { hrBelow?: number } }[] = [];
  if (input.plannedWorkoutId) {
    const [pw] = await ctx.db.select().from(plannedWorkouts).where(and(eq(plannedWorkouts.userId, ctx.userId), eq(plannedWorkouts.id, input.plannedWorkoutId)));
    if (pw) plannedSteps = (pw.steps ?? []) as typeof plannedSteps;
  }

  type Seg = { idx: number; kind: string; startTs: number; endTs: number; targetLow?: number; targetHigh?: number };
  const segs: Seg[] = [];

  if (input.manualBlocks?.length) {
    input.manualBlocks.forEach((b, i) => {
      segs.push({ idx: i + 1, kind: b.kind, startTs: ex.startTs + b.startOffsetSec, endTs: ex.startTs + b.endOffsetSec, targetLow: b.targetLow, targetHigh: b.targetHigh });
    });
  } else {
    // Auto-detect work vs non-work segments via HR threshold with 30s hysteresis merge.
    let inWork = samples[0].bpm >= threshold;
    let curStart = samples[0].ts;
    const rawRuns: { isWork: boolean; startTs: number; endTs: number }[] = [];
    for (let i = 1; i < samples.length; i++) {
      const nowWork = samples[i].bpm >= threshold;
      if (nowWork !== inWork) {
        rawRuns.push({ isWork: inWork, startTs: curStart, endTs: samples[i].ts });
        inWork = nowWork;
        curStart = samples[i].ts;
      }
    }
    rawRuns.push({ isWork: inWork, startTs: curStart, endTs: samples[samples.length - 1].ts });
    // Keep runs >= 45s (merge short blips into previous)
    const merged: typeof rawRuns = [];
    for (const r of rawRuns) {
      if (r.endTs - r.startTs < 45 && merged.length) merged[merged.length - 1].endTs = r.endTs;
      else if (merged.length && merged[merged.length - 1].isWork === r.isWork) merged[merged.length - 1].endTs = r.endTs;
      else merged.push({ ...r });
    }
    merged.forEach((r, i) => {
      const kind = r.isWork ? "work" : i === 0 ? "warmup" : i === merged.length - 1 ? "cooldown" : "recovery";
      segs.push({ idx: i + 1, kind, startTs: r.startTs, endTs: r.endTs });
    });
  }

  let block1Avg: number | null = null;
  const blocks = segs.map((s) => {
    const pts = samples.filter((p) => p.ts >= s.startTs && p.ts <= s.endTs);
    const bpms = pts.map((p) => p.bpm);
    const hrAvg = mean(bpms);
    if (s.kind === "work" && block1Avg == null && hrAvg != null) block1Avg = hrAvg;
    const secInTarget =
      s.targetLow != null || s.targetHigh != null
        ? pts.filter((p) => (s.targetLow == null || p.bpm >= s.targetLow) && (s.targetHigh == null || p.bpm <= s.targetHigh)).length *
          Math.max(1, Math.round((s.endTs - s.startTs) / Math.max(1, pts.length)))
        : null;
    return {
      idx: s.idx,
      kind: s.kind,
      startLocal: wall(s.startTs, ctx.timeZone).time,
      endLocal: wall(s.endTs, ctx.timeZone).time,
      durationSec: s.endTs - s.startTs,
      hrStart: bpms[0] ?? null,
      hrAvg: hrAvg == null ? null : round(hrAvg, 1),
      hrMax: bpms.length ? Math.max(...bpms) : null,
      hrMin: bpms.length ? Math.min(...bpms) : null,
      secInTarget,
      driftVsBlock1: s.kind === "work" && block1Avg != null && hrAvg != null ? round(hrAvg - block1Avg, 1) : null,
    };
  });

  const recoveries = blocks
    .filter((b) => b.kind === "recovery")
    .map((b, i) => {
      const seg = segs.find((s) => s.idx === b.idx)!;
      const pts = samples.filter((p) => p.ts >= seg.startTs && p.ts <= seg.endTs);
      const peak = pts.length ? Math.max(...pts.map((p) => p.bpm)) : null;
      const end = pts.length ? pts[pts.length - 1].bpm : null;
      const drop = peak != null && end != null ? round(peak - end, 1) : null;
      const gateHit = pts.find((p) => p.bpm <= gateBpm);
      return {
        idx: i + 1,
        hrPeak: peak,
        hrEnd: end,
        dropBpm: drop,
        dropRatePerMin: drop != null && b.durationSec > 0 ? round((drop / b.durationSec) * 60, 1) : null,
        reachedGateAtSec: gateHit ? gateHit.ts - seg.startTs : null,
      };
    });

  const plannedWorkCount = plannedSteps.filter((s) => s.kind === "work").reduce((a, s) => a + (s.repeat ?? 1), 0);
  const detectedWorkBlocks = blocks.filter((b) => b.kind === "work");
  const outOfPlanBlocks = plannedWorkCount > 0 && detectedWorkBlocks.length > plannedWorkCount ? detectedWorkBlocks.slice(plannedWorkCount) : [];

  const deviations: string[] = [];
  let score = 100;
  const warmup = blocks.find((b) => b.kind === "warmup");
  if (warmup?.hrAvg != null && warmup.hrAvg > threshold - 8) {
    deviations.push("warmup_too_high");
    score -= 10;
  }
  if (recoveries.some((r) => r.hrEnd != null && r.hrEnd > gateBpm + 8)) {
    deviations.push("recovery_above_target");
    score -= 15;
  }
  if (outOfPlanBlocks.length > 0) {
    deviations.push("extra_z4_volume");
    score -= Math.min(25, outOfPlanBlocks.length * 10);
  }
  if (detectedWorkBlocks.every((b) => (b.hrMax ?? 0) <= ctx.profile.maxHr)) {
    deviations.push("hr_cap_respected");
  }

  return {
    activityId: ex.id,
    plannedWorkoutId: input.plannedWorkoutId ?? null,
    mode: input.mode,
    workThresholdBpm: threshold,
    recoveryGateBpm: gateBpm,
    blocks,
    recoveries,
    outOfPlanBlocks,
    adherenceScore: Math.max(0, Math.min(100, score)),
    deviations,
  };
}

export async function handleCompareActivities(rawArgs: unknown, ctx: QueryCtx) {
  const { activityIds } = parseArgs(z.object({ activityIds: z.array(z.string().min(1)).min(2).max(10) }), rawArgs);
  const results = [];
  for (const id of activityIds) {
    const detail = await handleGetActivityEnhanced({ id }, ctx);
    if (!detail.workout) continue;
    const w = detail.workout;
    const nextDay = addDays(w.day, 1);
    const [nextScore] = await ctx.db
      .select({ recovery: dailyScores.recovery })
      .from(dailyScores)
      .where(and(eq(dailyScores.userId, ctx.userId), eq(dailyScores.day, nextDay)));
    const avgHr = w.aerobicMetrics.avgHrWorkBlocks;
    const speedMps = w.distanceKm != null && w.minutes > 0 ? (w.distanceKm * 1000) / (w.minutes * 60) : null;
    const efficiencyFactor = speedMps != null && avgHr != null && avgHr > 0 ? round(speedMps / avgHr, 4) : null;
    const recRow = nextScore?.recovery as { value?: number | null } | null | undefined;
    results.push({
      id: w.id,
      day: w.day,
      name: w.name,
      type: w.type,
      minutes: w.minutes,
      distanceKm: w.distanceKm,
      avgHr,
      paceSecPerKm: w.distanceKm && w.distanceKm > 0 ? round((w.minutes * 60) / w.distanceKm, 0) : null,
      efficiencyFactor,
      hrr60s: w.hrRecoveryDetail.hrr60s,
      strain: w.strain?.value ?? null,
      trimp: w.aerobicMetrics.trimp,
      cardiacDriftPct: w.aerobicMetrics.cardiacDriftPct,
      trainingEffect: w.trainingEffect,
      nextDayRecovery: recRow?.value == null ? null : round(recRow.value, 0),
    });
  }
  return { count: results.length, activities: results };
}

export async function handleGetIntradayBiometricsEnhanced(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      day: z.iso.date().optional(),
      types: z.array(z.string().min(1).max(50)).optional(),
      fromTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      toTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      bucketSec: z.union([z.literal(60), z.literal(300), z.literal(900)]).default(60),
      statsOnly: z.boolean().default(false),
      includeWaveform: z.boolean().default(false),
    }),
    rawArgs,
  );
  const d = input.day ?? todayOf(ctx);
  const bioWhere = input.types?.length
    ? and(eq(intradayBiometrics.userId, ctx.userId), eq(intradayBiometrics.day, d), inArray(intradayBiometrics.type, input.types))
    : and(eq(intradayBiometrics.userId, ctx.userId), eq(intradayBiometrics.day, d));
  const seriesWhere = input.types?.length
    ? and(eq(intradaySeries.userId, ctx.userId), eq(intradaySeries.day, d), inArray(intradaySeries.kind, input.types))
    : and(eq(intradaySeries.userId, ctx.userId), eq(intradaySeries.day, d));

  const [bios, series, records] = await Promise.all([
    ctx.db.select().from(intradayBiometrics).where(bioWhere),
    ctx.db.select().from(intradaySeries).where(seriesWhere),
    ctx.db
      .select()
      .from(healthRecords)
      .where(and(eq(healthRecords.userId, ctx.userId), eq(healthRecords.day, d)))
      .orderBy(desc(healthRecords.ts)),
  ]);

  const inWindow = (tsS: number) => {
    if (!input.fromTime && !input.toTime) return true;
    const t = wall(tsS, ctx.timeZone).time.slice(0, 5);
    if (input.fromTime && t < input.fromTime) return false;
    if (input.toTime && t > input.toTime) return false;
    return true;
  };

  const outSeries: Record<string, unknown> = {};
  for (const s of series) {
    const raw = Array.isArray(s.data) ? (s.data as ({ ts?: number; t?: number; v?: number; value?: number } | null)[]) : [];
    const filtered = raw
      .map((p) => {
        if (!p) return null;
        const tsRaw = p.ts ?? p.t ?? 0;
        const tsS = tsRaw > 1e12 ? Math.floor(tsRaw / 1000) : tsRaw;
        const val = p.v ?? p.value;
        return typeof val === "number" ? { ts: tsS, v: val } : null;
      })
      .filter((p): p is { ts: number; v: number } => p !== null && (p.ts === 0 || inWindow(p.ts)));
    const vals = filtered.map((p) => p.v).sort((a, b) => a - b);
    const stats = {
      count: vals.length,
      min: vals.length ? round(vals[0], 1) : null,
      max: vals.length ? round(vals[vals.length - 1], 1) : null,
      avg: vals.length ? round(mean(vals)!, 1) : null,
      p50: vals.length ? round(percentile(vals, 0.5)!, 1) : null,
    };
    if (input.statsOnly) {
      outSeries[s.kind] = { stats };
      continue;
    }
    const buckets = new Map<number, number[]>();
    for (const p of filtered) {
      const b = Math.floor(p.ts / input.bucketSec) * input.bucketSec;
      const arr = buckets.get(b) ?? [];
      arr.push(p.v);
      buckets.set(b, arr);
    }
    const downsampled = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([ts, arr]) => ({ ts, local: wall(ts, ctx.timeZone).time.slice(0, 5), v: round(mean(arr)!, 1) }));
    outSeries[s.kind] = { stats, bucketSec: input.bucketSec, points: downsampled };
  }

  return {
    day: d,
    biometrics: input.statsOnly
      ? Object.fromEntries(bios.map((b) => [b.type, { keys: b.data && typeof b.data === "object" ? Object.keys(b.data as Record<string, unknown>) : [] }]))
      : Object.fromEntries(bios.map((b) => [b.type, b.data])),
    series: outSeries,
    heartRhythmRecords: records.map((r) => ({
      id: r.id,
      kind: r.kind,
      ts: r.ts,
      at: tsPair(r.ts, ctx.timeZone),
      day: r.day,
      data: r.data,
      ...(input.includeWaveform && r.waveformGz ? { waveform: parseJsonGz<unknown>(r.waveformGz) } : {}),
    })),
  };
}

const DERIVED_TREND_METRICS = [
  "vo2max",
  "acwr",
  "training_load_acute",
  "training_load_chronic",
  "training_readiness",
  "pulse_age",
  "sleep_debt",
  "sleep_efficiency",
  "rem_min",
  "deep_min",
  "hr_recovery",
  "weekly_z13_min",
  "weekly_z45_min",
  "weekly_strength_min",
] as const;

export async function handleGetTrendEnhanced(rawArgs: unknown, ctx: QueryCtx) {
  const input = parseArgs(
    z.object({
      metric: z.string().min(1).max(60),
      start: z.iso.date().optional(),
      end: z.iso.date().optional(),
      bucket: z.enum(["day", "week", "month"]).default("day"),
    }),
    rawArgs,
  );
  const today = todayOf(ctx);
  const to = input.end && input.end <= today ? input.end : today;
  const reqStart = input.start ?? addDays(to, -29);
  const minStart = addDays(to, -364);
  const from = reqStart > to ? to : reqStart < minStart ? minStart : reqStart;
  const first = await firstDay(ctx);
  const effFrom = first && from < first ? first : from;

  const isCore = TREND_METRICS.some((m) => m.key === input.metric);
  const isDerived = (DERIVED_TREND_METRICS as readonly string[]).includes(input.metric);
  if (!isCore && !isDerived) {
    throw new AgentToolError(`Unknown trend metric: ${input.metric}`, 400, "VALIDATION_ERROR");
  }

  const rows = await loadDays(ctx, effFrom, to);
  const dmRows =
    input.metric === "vo2max"
      ? await ctx.db
          .select({ day: dailyMetrics.day, vo2maxDaily: dailyMetrics.vo2maxDaily, vo2maxRun: dailyMetrics.vo2maxRun, vo2maxGeneric: dailyMetrics.vo2maxGeneric })
          .from(dailyMetrics)
          .where(and(eq(dailyMetrics.userId, ctx.userId), gte(dailyMetrics.day, effFrom), lte(dailyMetrics.day, to)))
      : [];
  const vo2Map = new Map(dmRows.map((r) => [r.day, r.vo2maxRun ?? r.vo2maxDaily ?? r.vo2maxGeneric ?? null]));

  const coreDef = isCore ? TREND_METRICS.find((m) => m.key === (input.metric as TrendMetricKey))! : null;
  const pickDerived = (day: string): number | null => {
    const r = rows.get(day);
    if (!r) return null;
    switch (input.metric) {
      case "vo2max":
        return vo2Map.get(day) ?? (r.fitness && r.fitness.reason === null ? r.fitness.vo2max : null);
      case "acwr":
        return r.trainingLoad?.acwr ?? null;
      case "training_load_acute":
        return r.trainingLoad?.atl ?? null;
      case "training_load_chronic":
        return r.trainingLoad?.ctl ?? null;
      case "training_readiness":
        return r.recovery?.value ?? null;
      case "pulse_age":
        return r.healthspan && r.healthspan.reason === null ? r.healthspan.pulseAge : null;
      case "sleep_debt":
        return r.sleep?.debtMin ?? null;
      case "sleep_efficiency": {
        const s = r.sleep?.main;
        return s && s.end > s.start ? round((s.asleepMin / ((s.end - s.start) / 60)) * 100, 1) : null;
      }
      case "rem_min":
        return r.sleep?.main?.remMin ?? null;
      case "deep_min":
        return r.sleep?.main?.deepMin ?? null;
      case "hr_recovery": {
        const hrs = r.activities.map((a) => a.hrr?.after1Minute).filter((v): v is number => v != null);
        return hrs.length ? round(mean(hrs)!, 1) : null;
      }
      case "weekly_z13_min":
        return r.metrics?.lightModerateMin ?? null;
      case "weekly_z45_min":
        return r.metrics?.vigorousPeakMin ?? null;
      case "weekly_strength_min":
        return null;
      default:
        return null;
    }
  };

  const dailyPts: { day: string; value: number | null }[] = [];
  for (let d = effFrom; d <= to; d = addDays(d, 1)) {
    const row = rows.get(d);
    const val = coreDef ? (row ? coreDef.pick(row) : null) : pickDerived(d);
    dailyPts.push({ day: d, value: val == null ? null : round(val, 2) });
  }

  const allVals = dailyPts.map((p) => p.value).filter((v): v is number => v != null).sort((a, b) => a - b);
  const stats = meanSd(allVals);

  let points: { key: string; value: number | null; observedDays: number }[];
  if (input.bucket === "day") {
    points = dailyPts.map((p) => ({ key: p.day, value: p.value, observedDays: p.value == null ? 0 : 1 }));
  } else {
    const groups = new Map<string, number[]>();
    for (const p of dailyPts) {
      const k = input.bucket === "week" ? isoWeekKey(p.day) : p.day.slice(0, 7);
      const arr = groups.get(k) ?? [];
      if (p.value != null) arr.push(p.value);
      groups.set(k, arr);
    }
    points = [...groups.entries()].map(([k, arr]) => ({
      key: k,
      value: arr.length ? round(mean(arr)!, 2) : null,
      observedDays: arr.length,
    }));
  }

  return {
    metric: input.metric,
    label: coreDef?.label ?? input.metric,
    unit: coreDef?.unit ?? null,
    start: effFrom,
    end: to,
    bucket: input.bucket,
    calendarDays: daysBetween(effFrom, to) + 1,
    observedDays: allVals.length,
    average: stats.mean == null ? null : round(stats.mean, 2),
    sd: stats.sd == null ? null : round(stats.sd, 2),
    p10: allVals.length ? round(percentile(allVals, 0.1)!, 2) : null,
    p50: allVals.length ? round(percentile(allVals, 0.5)!, 2) : null,
    p90: allVals.length ? round(percentile(allVals, 0.9)!, 2) : null,
    points,
  };
}
