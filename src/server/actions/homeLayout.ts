"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { HOME_MODULES, resolveLayout } from "@/lib/homeLayout";
import { currentUser, SIGNED_OUT } from "../auth";
import { getDb } from "../db";
import { profile } from "../db/schema";
import type { ActionResult } from "./journal";

const HomeLayoutInput = z.object({
  order: z.array(z.enum(HOME_MODULES)),
  hidden: z.array(z.enum(HOME_MODULES)),
});

export async function saveHomeLayoutAction(input: z.input<typeof HomeLayoutInput>): Promise<ActionResult> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const r = HomeLayoutInput.safeParse(input);
  if (!r.success) return { ok: false, error: r.error.issues[0].message };
  const normalized = resolveLayout(r.data);
  await getDb()
    .update(profile)
    .set({ homeLayout: normalized, updatedAt: Math.floor(Date.now() / 1000) })
    .where(eq(profile.userId, user.userId));
  revalidatePath("/");
  return { ok: true, data: undefined };
}
