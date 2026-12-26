"use server";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { currentUser, SIGNED_OUT } from "../auth";
import { getDb } from "../db";
import { bloodPressureReadings } from "../db/schema";
import { parseBloodPressureCsv } from "../ingest/csvBloodPressure";
import { userTimeZone } from "../profile";
import { fromWall, localDay } from "../time";
import type { ActionResult } from "./journal";

const AddBp = z.object({
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).optional(),
  systolic: z.number().int().min(40).max(300),
  diastolic: z.number().int().min(20).max(200),
  pulseBpm: z.number().int().min(20).max(250).nullable().optional(),
  position: z.string().max(40).nullable().optional(),
  arm: z.string().max(40).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
});

export async function addBloodPressure(input: z.input<typeof AddBp>): Promise<ActionResult<{ id: number | null; duplicate: boolean }>> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const r = AddBp.safeParse(input);
  if (!r.success) return { ok: false, error: r.error.issues[0].message };
  if (r.data.systolic <= r.data.diastolic) return { ok: false, error: "Systolic must be higher than diastolic." };
  const db = getDb();
  const tz = (await userTimeZone(db, user.userId)) ?? "UTC";
  const nowS = Math.floor(Date.now() / 1000);
  const measuredAt = r.data.at ? fromWall(r.data.at, tz) : nowS;
  const day = localDay(measuredAt, tz);
  const ins = await db
    .insert(bloodPressureReadings)
    .values({
      userId: user.userId,
      measuredAt,
      day,
      systolic: r.data.systolic,
      diastolic: r.data.diastolic,
      pulseBpm: r.data.pulseBpm ?? null,
      position: r.data.position?.trim() || null,
      arm: r.data.arm?.trim() || null,
      notes: r.data.notes?.trim() || null,
      source: "manual",
      createdAt: nowS,
    })
    .onConflictDoNothing()
    .returning({ id: bloodPressureReadings.id });
  revalidatePath("/health/monitor");
  revalidatePath("/journal");
  revalidatePath("/trends");
  return { ok: true, data: { id: ins[0]?.id ?? null, duplicate: ins.length === 0 } };
}

const DeleteBp = z.object({ id: z.number().int().positive() });

export async function deleteBloodPressure(input: z.input<typeof DeleteBp>): Promise<ActionResult> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const r = DeleteBp.safeParse(input);
  if (!r.success) return { ok: false, error: r.error.issues[0].message };
  const gone = await getDb()
    .delete(bloodPressureReadings)
    .where(and(eq(bloodPressureReadings.userId, user.userId), eq(bloodPressureReadings.id, r.data.id)))
    .returning({ id: bloodPressureReadings.id });
  revalidatePath("/health/monitor");
  revalidatePath("/journal");
  revalidatePath("/trends");
  return gone.length ? { ok: true, data: undefined } : { ok: false, error: "Reading not found." };
}

const ImportCsv = z.object({
  csv: z.string().min(1).max(2_000_000),
  delimiter: z.string().max(2).optional(),
  mapping: z.object({
    date: z.number().int().min(0),
    time: z.number().int().min(0).nullable().optional(),
    systolic: z.number().int().min(0),
    diastolic: z.number().int().min(0),
    pulse: z.number().int().min(0).nullable().optional(),
    position: z.number().int().min(0).nullable().optional(),
    arm: z.number().int().min(0).nullable().optional(),
    notes: z.number().int().min(0).nullable().optional(),
  }),
});

export async function importBloodPressureCsv(
  input: z.input<typeof ImportCsv>,
): Promise<ActionResult<{ inserted: number; duplicates: number; invalid: number }>> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const r = ImportCsv.safeParse(input);
  if (!r.success) return { ok: false, error: r.error.issues[0].message };
  const db = getDb();
  const tz = (await userTimeZone(db, user.userId)) ?? "UTC";
  const nowS = Math.floor(Date.now() / 1000);
  const { parsed, invalid } = parseBloodPressureCsv(r.data.csv, r.data.mapping, tz, r.data.delimiter);
  if (!parsed.length) return { ok: false, error: `No valid readings found (${invalid} invalid rows).` };
  let inserted = 0;
  const CHUNK = 500;
  for (let i = 0; i < parsed.length; i += CHUNK) {
    const batch = parsed.slice(i, i + CHUNK).map((p) => ({ userId: user.userId, ...p, source: "csv", createdAt: nowS }));
    const res = await db.insert(bloodPressureReadings).values(batch).onConflictDoNothing().returning({ id: bloodPressureReadings.id });
    inserted += res.length;
  }
  revalidatePath("/health/monitor");
  revalidatePath("/journal");
  revalidatePath("/trends");
  return { ok: true, data: { inserted, duplicates: parsed.length - inserted, invalid } };
}
