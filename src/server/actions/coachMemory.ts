"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { currentUser, SIGNED_OUT } from "../auth";
import { clearMemories, deleteMemory, MEMORY_CATEGORIES, putMemory } from "../coach/memory";
import { getDb } from "../db";
import { userTimeZone } from "../profile";
import { localDay } from "../time";
import type { ActionResult } from "./journal";

const SaveMemory = z.object({
  id: z.string().min(1).max(100).optional(),
  text: z.string().trim().min(2).max(240),
  category: z.enum(MEMORY_CATEGORIES),
  expiresDay: z.iso.date().nullable().optional(),
});

export async function saveCoachMemory(input: z.input<typeof SaveMemory>): Promise<ActionResult> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const r = SaveMemory.safeParse(input);
  if (!r.success) return { ok: false, error: r.error.issues[0].message };
  const db = getDb();
  const tz = (await userTimeZone(db, user.userId)) ?? "UTC";
  await putMemory(db, user.userId, {
    id: r.data.id,
    text: r.data.text,
    category: r.data.category,
    sourceDay: localDay(Date.now() / 1000, tz),
    expiresDay: r.data.expiresDay ?? null,
  });
  revalidatePath("/coach/memory");
  return { ok: true, data: undefined };
}

export async function deleteCoachMemory(id: string): Promise<ActionResult> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  await deleteMemory(getDb(), user.userId, id);
  revalidatePath("/coach/memory");
  return { ok: true, data: undefined };
}

export async function clearAllCoachMemories(): Promise<ActionResult> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  await clearMemories(getDb(), user.userId);
  revalidatePath("/coach/memory");
  return { ok: true, data: undefined };
}
