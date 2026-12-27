"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { computeDerivedLabs } from "@/core/algorithms/ckm";
import { currentUser, SIGNED_OUT } from "../auth";
import { getDb } from "../db";
import { labResults, profile } from "../db/schema";
import { localDay } from "../time";
import { syncAndWait } from "../worker";
import type { ActionResult } from "./journal";

const LabInput = z.object({
  day: z.iso.date().optional(),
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
});

export async function logLabResultAction(input: z.input<typeof LabInput>): Promise<ActionResult<{ id: number }>> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const parsed = LabInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const d = parsed.data;
  const { cholHdlRatio, homaIr } = computeDerivedLabs(d);
  if (cholHdlRatio == null && d.egfr == null && homaIr == null && d.hbA1cPct == null && d.apoBMgDl == null && d.ldlMgDl == null) {
    return { ok: false, error: "Provide at least one biomarker value." };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const [prof] = await getDb().select({ timeZone: profile.timeZone }).from(profile).where(eq(profile.userId, user.userId));
  const day = d.day ?? localDay(nowSec, prof?.timeZone ?? "UTC");
  const [inserted] = await getDb()
    .insert(labResults)
    .values({
      userId: user.userId,
      day,
      measuredAt: nowSec,
      totalCholMgDl: d.totalCholMgDl ?? null,
      hdlMgDl: d.hdlMgDl ?? null,
      cholHdlRatio,
      egfr: d.egfr ?? null,
      fastingGlucoseMgDl: d.fastingGlucoseMgDl ?? null,
      fastingInsulinUiuMl: d.fastingInsulinUiuMl ?? null,
      homaIr,
      hbA1cPct: d.hbA1cPct ?? null,
      ldlMgDl: d.ldlMgDl ?? null,
      triglyceridesMgDl: d.triglyceridesMgDl ?? null,
      apoBMgDl: d.apoBMgDl ?? null,
      notes: d.notes ?? null,
      source: "manual",
      createdAt: nowSec,
    })
    .returning({ id: labResults.id });

  revalidatePath("/health/healthspan");
  revalidatePath("/data");
  void syncAndWait(user.userId).catch(() => {});
  return { ok: true, data: { id: inserted.id } };
}

export async function deleteLabResultAction(id: number): Promise<ActionResult> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: "Invalid lab result id" };
  await getDb().delete(labResults).where(and(eq(labResults.userId, user.userId), eq(labResults.id, id)));
  revalidatePath("/health/healthspan");
  revalidatePath("/data");
  return { ok: true, data: undefined };
}
