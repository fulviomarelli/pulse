"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { currentUser, SIGNED_OUT } from "../auth";
import { getDb } from "../db";
import { weeklyGoals } from "../db/schema";
import type { ActionResult } from "./journal";

const GoalsInput = z.object({
  sleepHoursTarget: z.coerce.number().min(4).max(12),
  strainTarget: z.coerce.number().min(4).max(21),
  zone13MinTarget: z.coerce.number().int().min(0).max(1500),
  zone45MinTarget: z.coerce.number().int().min(0).max(1000),
  strengthMinTarget: z.coerce.number().int().min(0).max(1000),
  stepsDailyTarget: z.coerce.number().int().min(1000).max(50000),
  caloriesDailyTarget: z.coerce.number().int().min(800).max(8000).nullable().optional(),
});

export async function saveWeeklyGoals(input: z.input<typeof GoalsInput>): Promise<ActionResult> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const r = GoalsInput.safeParse(input);
  if (!r.success) return { ok: false, error: r.error.issues[0].message };
  const nowS = Math.floor(Date.now() / 1000);
  const row = {
    userId: user.userId,
    sleepHoursTarget: r.data.sleepHoursTarget,
    strainTarget: r.data.strainTarget,
    zone13MinTarget: r.data.zone13MinTarget,
    zone45MinTarget: r.data.zone45MinTarget,
    strengthMinTarget: r.data.strengthMinTarget,
    stepsDailyTarget: r.data.stepsDailyTarget,
    caloriesDailyTarget: r.data.caloriesDailyTarget ?? null,
    updatedAt: nowS,
  };
  await getDb().insert(weeklyGoals).values(row).onConflictDoUpdate({ target: weeklyGoals.userId, set: row });
  revalidatePath("/goals");
  revalidatePath("/");
  return { ok: true, data: undefined };
}
