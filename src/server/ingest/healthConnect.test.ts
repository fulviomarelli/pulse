import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { issueApiToken, revokeUserApiToken, verifyBearerToken } from "../apiTokens";
import { bloodPressureReadings, bodyCompositionReadings, exercises, exerciseTelemetry } from "../db/schema";
import { freshDb, USER } from "../testing";
import { ingestHealthConnect } from "./healthConnect";

describe("Health Connect ingest & API tokens", () => {
  it("issues, verifies and revokes SHA-256 hashed Bearer tokens", async () => {
    const db = await freshDb();
    const issued = await issueApiToken(db, USER, "Pixel Phone", 1000);
    expect(issued.token.startsWith("pulse_")).toBe(true);
    expect(await verifyBearerToken(db, `Bearer ${issued.token}`, 1010)).toBe(USER);
    expect(await verifyBearerToken(db, "Bearer pulse_invalid_token_value", 1010)).toBeNull();
    expect(await revokeUserApiToken(db, USER, issued.id, 1020)).toBe(true);
    expect(await verifyBearerToken(db, `Bearer ${issued.token}`, 1030)).toBeNull();
  });

  it("preserves multiple BP readings per day and deduplicates exact repeats", async () => {
    const db = await freshDb();
    const r1 = await ingestHealthConnect(db, USER, "Europe/Rome", {
      bloodPressure: [
        { measuredAt: 1700000000, systolic: 120, diastolic: 78, pulseBpm: 62 },
        { measuredAt: 1700010000, systolic: 126, diastolic: 82, pulseBpm: 66 },
        { measuredAt: 1700000000, systolic: 120, diastolic: 78, pulseBpm: 62 },
      ],
      bodyComposition: [
        { measuredAt: 1700000000, leanMassKg: 60.5, boneMassKg: 3.1, bodyWaterPct: 58.2 },
      ],
    });
    expect(r1.bloodPressure).toEqual({ inserted: 2, skipped: 1 });
    expect(r1.bodyComposition).toEqual({ inserted: 1, skipped: 0 });
    expect(await db.select().from(bloodPressureReadings)).toHaveLength(2);
    expect(await db.select().from(bodyCompositionReadings)).toHaveLength(1);
  });

  it("merges HC workout telemetry non-destructively within ±5 min of a Google workout", async () => {
    const db = await freshDb();
    await db.insert(exercises).values({
      userId: USER,
      id: "google-run-1",
      day: "2026-10-01",
      startTs: 1760000000,
      endTs: 1760003600,
      type: "RUNNING",
      name: "Morning Run",
      calories: 500,
      distanceM: 10000,
      source: "FITBIT",
    });

    const res = await ingestHealthConnect(db, USER, "Europe/Rome", {
      exercises: [
        {
          startTs: 1760000120, // +2 min inside ±5 min window
          endTs: 1760003700,
          type: "RUNNING",
          calories: 999, // must NOT overwrite Google's 500
          distanceM: 12345, // must NOT overwrite Google's 10000
          power: [{ ts: 1760000120, value: 260 }, { ts: 1760000200, value: 300 }],
          route: [{ ts: 1760000120, lat: 45.4642, lng: 9.19 }],
        },
        {
          startTs: 1760050000, // separate workout outside window
          endTs: 1760053600,
          type: "BIKING",
          name: "Indoor Ride",
          avgPowerW: 210,
        },
      ],
    });

    expect(res.exercises).toEqual({ matched: 1, created: 1, telemetryUpdated: 2 });
    const [g] = await db.select().from(exercises).where(eq(exercises.id, "google-run-1"));
    expect(g.calories).toBe(500);
    expect(g.distanceM).toBe(10000);
    expect(g.hcSource).toBe("health_connect");
    const [tel] = await db.select().from(exerciseTelemetry).where(eq(exerciseTelemetry.exerciseId, "google-run-1"));
    expect(tel.avgPowerW).toBe(280);
    expect(tel.maxPowerW).toBe(300);
    expect(tel.routeGz).not.toBeNull();
  });
});
