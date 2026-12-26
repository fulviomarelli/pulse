"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { issueApiToken, revokeUserApiToken } from "../apiTokens";
import { currentUser, SIGNED_OUT } from "../auth";
import { getDb } from "../db";
import type { ActionResult } from "./journal";

const CreateToken = z.object({ name: z.string().trim().min(1).max(60) });
const RevokeToken = z.object({ id: z.number().int().positive() });

export async function createApiToken(input: z.input<typeof CreateToken>): Promise<ActionResult<{ id: number; name: string; tokenPrefix: string; createdAt: number; token: string }>> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const r = CreateToken.safeParse(input);
  if (!r.success) return { ok: false, error: r.error.issues[0].message };
  const created = await issueApiToken(getDb(), user.userId, r.data.name);
  revalidatePath("/settings");
  return { ok: true, data: created };
}

export async function revokeApiToken(input: z.input<typeof RevokeToken>): Promise<ActionResult> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const r = RevokeToken.safeParse(input);
  if (!r.success) return { ok: false, error: r.error.issues[0].message };
  const ok = await revokeUserApiToken(getDb(), user.userId, r.data.id);
  revalidatePath("/settings");
  return ok ? { ok: true, data: undefined } : { ok: false, error: "Token not found or already revoked." };
}
