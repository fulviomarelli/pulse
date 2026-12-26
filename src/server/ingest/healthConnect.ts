// Health Connect & personal ingest handler: blood pressure, advanced body composition, and exercise telemetry
// with non-destructive ±5 min deduplication against Google Health workouts.
import { gzipSync } from "node:zlib";
import { and, eq, gte, lte } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db";
import { bloodPressureReadings, bodyCompositionReadings, exercises, exerciseTelemetry } from "../db/schema";
import { archivePage } from "../sources/google/client";
import { localDay } from "../time";

const MATCH_WINDOW_S = 300; // ±5 min non-destructive workout match

const TsSchema = z.union([
  z.number().finite().positive(), // unix seconds (or ms if > 1e12)
  z.string().min(1),
]).transform((v) => {
  if (typeof v === "number") return Math.floor(v > 1e12 ? v / 1000 : v);
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) throw new Error(`Invalid timestamp: ${v}`);
  return Math.floor(ms / 1000);
});

const SamplePoint = z.object({ ts: TsSchema, value: z.number().finite() });
const RoutePoint = z.object({
  ts: TsSchema,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  altM: z.number().finite().optional(),
  hAccM: z.number().finite().optional(),
});

export const HealthConnectPayload = z.object({
  bloodPressure: z
    .array(
      z.object({
        measuredAt: TsSchema,
        systolic: z.number().int().min(40).max(300),
        diastolic: z.number().int().min(20).max(200),
        pulseBpm: z.number().int().min(20).max(250).nullable().optional(),
        position: z.string().max(40).nullable().optional(),
        arm: z.string().max(40).nullable().optional(),
        notes: z.string().max(500).nullable().optional(),
        externalId: z.string().max(200).nullable().optional(),
      }),
    )
    .max(5000)
    .optional(),
  bodyComposition: z
    .array(
      z.object({
        measuredAt: TsSchema,
        leanMassKg: z.number().min(1).max(250).nullable().optional(),
        boneMassKg: z.number().min(0.1).max(30).nullable().optional(),
        bodyWaterPct: z.number().min(1).max(100).nullable().optional(),
        externalId: z.string().max(200).nullable().optional(),
      }),
    )
    .max(5000)
    .optional(),
  exercises: z
    .array(
      z.object({
        startTs: TsSchema,
        endTs: TsSchema,
        type: z.string().min(1).max(80),
        name: z.string().max(120).nullable().optional(),
        calories: z.number().min(0).max(30000).nullable().optional(),
        distanceM: z.number().min(0).max(1_000_000).nullable().optional(),
        route: z.array(RoutePoint).max(50_000).optional(),
        laps: z.array(z.record(z.string(), z.unknown())).max(5000).optional(),
        power: z.array(SamplePoint).max(100_000).optional(),
        speed: z.array(SamplePoint).max(100_000).optional(),
        cadence: z.array(SamplePoint).max(100_000).optional(),
        avgPowerW: z.number().finite().min(0).max(5000).nullable().optional(),
        maxPowerW: z.number().finite().min(0).max(5000).nullable().optional(),
        avgSpeedMps: z.number().finite().min(0).max(100).nullable().optional(),
        avgCadence: z.number().finite().min(0).max(400).nullable().optional(),
        externalId: z.string().max(200).nullable().optional(),
      }),
    )
    .max(500)
    .optional(),
});

export type HealthConnectInput = z.infer<typeof HealthConnectPayload>;

export type IngestResult = {
  bloodPressure: { inserted: number; skipped: number };
  bodyComposition: { inserted: number; skipped: number };
  exercises: { matched: number; created: number; telemetryUpdated: number };
};

const avg = (xs: { value: number }[] | undefined) => (xs?.length ? xs.reduce((s, x) => s + x.value, 0) / xs.length : null);
const max = (xs: { value: number }[] | undefined) => (xs?.length ? Math.max(...xs.map((x) => x.value)) : null);
const gz = (v: unknown[] | undefined) => (v?.length ? gzipSync(JSON.stringify(v)) : null);

export async function ingestHealthConnect(
  db: Db,
  userId: number,
  tz: string,
  payload: HealthConnectInput,
  rawBody?: string,
  nowS = Math.floor(Date.now() / 1000),
): Promise<IngestResult> {
  if (rawBody) {
    await archivePage(db, userId, { type: "health-connect", rangeStart: nowS, rangeEnd: nowS, body: rawBody, fetchedAt: nowS });
  }

  const bpRes = { inserted: 0, skipped: 0 };
  if (payload.bloodPressure?.length) {
    const rows = payload.bloodPressure
      .filter((b) => b.systolic > b.diastolic)
      .map((b) => ({
        userId,
        measuredAt: b.measuredAt,
        day: localDay(b.measuredAt, tz),
        systolic: b.systolic,
        diastolic: b.diastolic,
        pulseBpm: b.pulseBpm ?? null,
        position: b.position ?? null,
        arm: b.arm ?? null,
        notes: b.notes ?? null,
        source: "health_connect",
        externalId: b.externalId ?? null,
        createdAt: nowS,
      }));
    const ins = rows.length
      ? await db.insert(bloodPressureReadings).values(rows).onConflictDoNothing().returning({ id: bloodPressureReadings.id })
      : [];
    bpRes.inserted = ins.length;
    bpRes.skipped = payload.bloodPressure.length - ins.length;
  }

  const bcRes = { inserted: 0, skipped: 0 };
  if (payload.bodyComposition?.length) {
    const rows = payload.bodyComposition
      .filter((c) => c.leanMassKg != null || c.boneMassKg != null || c.bodyWaterPct != null)
      .map((c) => ({
        userId,
        measuredAt: c.measuredAt,
        day: localDay(c.measuredAt, tz),
        leanMassKg: c.leanMassKg ?? null,
        boneMassKg: c.boneMassKg ?? null,
        bodyWaterPct: c.bodyWaterPct ?? null,
        source: "health_connect",
        externalId: c.externalId ?? null,
        createdAt: nowS,
      }));
    const ins = rows.length
      ? await db.insert(bodyCompositionReadings).values(rows).onConflictDoNothing().returning({ id: bodyCompositionReadings.id })
      : [];
    bcRes.inserted = ins.length;
    bcRes.skipped = payload.bodyComposition.length - ins.length;
  }

  const exRes = { matched: 0, created: 0, telemetryUpdated: 0 };
  for (const ex of payload.exercises ?? []) {
    if (ex.endTs < ex.startTs) continue;
    const candidates = await db
      .select({ id: exercises.id, startTs: exercises.startTs, source: exercises.source })
      .from(exercises)
      .where(and(eq(exercises.userId, userId), gte(exercises.startTs, ex.startTs - MATCH_WINDOW_S), lte(exercises.startTs, ex.startTs + MATCH_WINDOW_S)));
    // Prefer closest non-health_connect (Google Health) workout; else closest existing match.
    candidates.sort((a, b) => {
      const aGoogle = a.source === "health_connect" ? 1 : 0;
      const bGoogle = b.source === "health_connect" ? 1 : 0;
      return aGoogle - bGoogle || Math.abs(a.startTs - ex.startTs) - Math.abs(b.startTs - ex.startTs);
    });
    let exerciseId: string;
    if (candidates.length) {
      exerciseId = candidates[0].id;
      exRes.matched++;
      // Non-destructive merge: keep Google's primary fields intact, only mark hcSource.
      await db.update(exercises).set({ hcSource: "health_connect" }).where(and(eq(exercises.userId, userId), eq(exercises.id, exerciseId)));
    } else {
      exerciseId = ex.externalId ? `hc:${ex.externalId}` : `hc:${ex.startTs}`;
      await db
        .insert(exercises)
        .values({
          userId,
          id: exerciseId,
          day: localDay(ex.startTs, tz),
          startTs: ex.startTs,
          endTs: ex.endTs,
          type: ex.type.toUpperCase(),
          name: ex.name ?? null,
          calories: ex.calories ?? null,
          distanceM: ex.distanceM ?? null,
          hcSource: "health_connect",
          source: "health_connect",
        })
        .onConflictDoNothing();
      exRes.created++;
    }

    const hasTelemetry = !!(
      ex.route?.length ||
      ex.laps?.length ||
      ex.power?.length ||
      ex.speed?.length ||
      ex.cadence?.length ||
      ex.avgPowerW != null ||
      ex.maxPowerW != null ||
      ex.avgSpeedMps != null ||
      ex.avgCadence != null
    );
    if (hasTelemetry) {
      const row = {
        userId,
        exerciseId,
        routeGz: gz(ex.route),
        lapsJson: ex.laps?.length ? ex.laps : null,
        powerGz: gz(ex.power),
        speedGz: gz(ex.speed),
        cadenceGz: gz(ex.cadence),
        avgPowerW: ex.avgPowerW ?? avg(ex.power),
        maxPowerW: ex.maxPowerW ?? max(ex.power),
        avgSpeedMps: ex.avgSpeedMps ?? avg(ex.speed),
        avgCadence: ex.avgCadence ?? avg(ex.cadence),
        updatedAt: nowS,
      };
      await db
        .insert(exerciseTelemetry)
        .values(row)
        .onConflictDoUpdate({
          target: [exerciseTelemetry.userId, exerciseTelemetry.exerciseId],
          set: {
            ...(row.routeGz && { routeGz: row.routeGz }),
            ...(row.lapsJson && { lapsJson: row.lapsJson }),
            ...(row.powerGz && { powerGz: row.powerGz }),
            ...(row.speedGz && { speedGz: row.speedGz }),
            ...(row.cadenceGz && { cadenceGz: row.cadenceGz }),
            ...(row.avgPowerW != null && { avgPowerW: row.avgPowerW }),
            ...(row.maxPowerW != null && { maxPowerW: row.maxPowerW }),
            ...(row.avgSpeedMps != null && { avgSpeedMps: row.avgSpeedMps }),
            ...(row.avgCadence != null && { avgCadence: row.avgCadence }),
            updatedAt: nowS,
          },
        });
      exRes.telemetryUpdated++;
    }
  }

  return { bloodPressure: bpRes, bodyComposition: bcRes, exercises: exRes };
}
