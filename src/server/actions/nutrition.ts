"use server";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import type { LogData } from "@/lib/log";
import { currentUser, SIGNED_OUT } from "../auth";
import { getDb } from "../db";
import { loggedEntries } from "../db/schema";
import { logFor } from "../logging";
import { userTimeZone } from "../profile";
import { addDays, localDay } from "../time";
import type { ActionResult } from "./journal";

/** Copies all nutrition-log entries from yesterday onto today via the standard logFor path. */
export async function copyYesterdayMeals(): Promise<ActionResult<{ copied: number }>> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const db = getDb();
  const tz = (await userTimeZone(db, user.userId)) ?? "UTC";
  const today = localDay(Date.now() / 1000, tz);
  const yesterday = addDays(today, -1);
  const items = await db
    .select()
    .from(loggedEntries)
    .where(and(eq(loggedEntries.userId, user.userId), eq(loggedEntries.type, "nutrition-log"), eq(loggedEntries.day, yesterday)));
  if (!items.length) return { ok: false, error: "No meals logged yesterday." };
  let copied = 0;
  for (const item of items) {
    const f = item.data as LogData["nutrition-log"];
    const res = await logFor(user.userId, {
      kind: "food",
      name: f.name ?? "",
      meal: f.meal,
      kcal: f.kcal,
      protein: f.protein ?? null,
      carbs: f.carbs ?? null,
      fat: f.fat ?? null,
    });
    if (res.ok) copied++;
  }
  revalidatePath("/nutrition");
  revalidatePath("/journal");
  return { ok: true, data: { copied } };
}
