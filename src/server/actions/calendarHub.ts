"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { recordMutation } from "../agent/common";
import { handleExportWorkout, handleLinkActivityToPlan } from "../agent/plans";
import { currentUser, SIGNED_OUT } from "../auth";
import { getDb } from "../db";
import { plannedWorkouts } from "../db/schema";
import { ctxOf } from "../queries/common";
import type { ActionResult } from "./journal";

const MoveSchema = z.object({ id: z.string().min(1).max(100), day: z.iso.date() });
const StatusSchema = z.object({ id: z.string().min(1).max(100), status: z.enum(["planned", "completed", "skipped"]) });
const LinkSchema = z.object({ plannedWorkoutId: z.string().min(1).max(100), activityId: z.string().max(150).optional() });
const ExportSchema = z.object({ plannedWorkoutId: z.string().min(1).max(100), format: z.enum(["ics", "zwo", "tcx", "json"]) });

export async function movePlannedWorkoutAction(input: z.input<typeof MoveSchema>): Promise<ActionResult> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const parsed = MoveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const ctx = await ctxOf(getDb(), user.userId);
  const [before] = await ctx.db
    .select()
    .from(plannedWorkouts)
    .where(and(eq(plannedWorkouts.userId, user.userId), eq(plannedWorkouts.id, parsed.data.id)));
  if (!before) return { ok: false, error: "Planned workout not found." };
  const after = { ...before, day: parsed.data.day, updatedAt: Math.floor(Date.now() / 1000) };
  await ctx.db
    .update(plannedWorkouts)
    .set({ day: parsed.data.day, updatedAt: after.updatedAt })
    .where(and(eq(plannedWorkouts.userId, user.userId), eq(plannedWorkouts.id, parsed.data.id)));
  await recordMutation(ctx, {
    tool: "calendar.move_planned_workout",
    entityType: "planned_workout",
    entityId: parsed.data.id,
    before,
    after,
    actor: "ui",
  });
  revalidatePath("/calendar");
  return { ok: true, data: undefined };
}

export async function setPlannedWorkoutStatusAction(input: z.input<typeof StatusSchema>): Promise<ActionResult> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const parsed = StatusSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const ctx = await ctxOf(getDb(), user.userId);
  const [before] = await ctx.db
    .select()
    .from(plannedWorkouts)
    .where(and(eq(plannedWorkouts.userId, user.userId), eq(plannedWorkouts.id, parsed.data.id)));
  if (!before) return { ok: false, error: "Planned workout not found." };
  const after = { ...before, status: parsed.data.status, updatedAt: Math.floor(Date.now() / 1000) };
  await ctx.db
    .update(plannedWorkouts)
    .set({ status: parsed.data.status, updatedAt: after.updatedAt })
    .where(and(eq(plannedWorkouts.userId, user.userId), eq(plannedWorkouts.id, parsed.data.id)));
  await recordMutation(ctx, {
    tool: "calendar.set_planned_workout_status",
    entityType: "planned_workout",
    entityId: parsed.data.id,
    before,
    after,
    actor: "ui",
  });
  revalidatePath("/calendar");
  return { ok: true, data: undefined };
}

export async function linkPlannedWorkoutAction(input: z.input<typeof LinkSchema>): Promise<ActionResult<{ linkedActivityId: string }>> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const parsed = LinkSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const ctx = await ctxOf(getDb(), user.userId);
  try {
    const res = await handleLinkActivityToPlan({ ...parsed.data, autoMatch: !parsed.data.activityId }, ctx);
    revalidatePath("/calendar");
    return { ok: true, data: { linkedActivityId: res.linkedActivityId } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not link activity." };
  }
}

export async function exportPlannedWorkoutAction(
  input: z.input<typeof ExportSchema>,
): Promise<ActionResult<{ filename: string; contentType: string; content: string }>> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const parsed = ExportSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const ctx = await ctxOf(getDb(), user.userId);
  try {
    const res = await handleExportWorkout(parsed.data, ctx);
    return { ok: true, data: { filename: res.filename, contentType: res.contentType, content: res.content } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Export failed." };
  }
}
