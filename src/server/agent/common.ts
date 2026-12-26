// Shared helpers for the Pulse MCP agent layer: typed errors, dual timestamps,
// idempotency keys, reversible audit log, and workout overlap/richness scoring.
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { mcpAuditLog, mcpIdempotency } from "../db/schema";
import type { QueryCtx } from "../queries/common";
import { wall } from "../time";

export type AgentErrorCode =
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "READ_ONLY_RAW"
  | "DUPLICATE_DETECTED"
  | "INTERNAL_ERROR";

export class AgentToolError extends Error {
  constructor(
    message: string,
    public status: 400 | 404 | 409 | 500 = 400,
    public code: AgentErrorCode = status === 404 ? "NOT_FOUND" : status === 409 ? "CONFLICT" : "VALIDATION_ERROR",
  ) {
    super(message);
    this.name = "AgentToolError";
  }
}

export const round = (v: number, dp = 0) => Math.round(v * 10 ** dp) / 10 ** dp;

export type TsPair = { epochMs: number; localISO: string; timeZone: string };

/** Returns both epochMs and local wall-clock ISO string for the user's timezone. */
export function tsPair(epochS: number | null | undefined, tz: string): TsPair | null {
  if (epochS == null || !Number.isFinite(epochS)) return null;
  const w = wall(epochS, tz);
  return { epochMs: Math.round(epochS * 1000), localISO: `${w.day}T${w.time}`, timeZone: tz };
}

export function parseArgs<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) {
    const first = r.error.issues[0];
    throw new AgentToolError(`${first.path.join(".") || "args"}: ${first.message}`, 400, "VALIDATION_ERROR");
  }
  return r.data;
}

/** Runs a write tool with optional idempotencyKey caching backed by `mcp_idempotency`. */
export async function withIdempotency<T>(
  ctx: QueryCtx,
  tool: string,
  idempotencyKey: string | undefined | null,
  fn: () => Promise<T>,
): Promise<T> {
  const key = idempotencyKey?.trim();
  if (!key) return fn();
  const [hit] = await ctx.db
    .select({ response: mcpIdempotency.response })
    .from(mcpIdempotency)
    .where(and(eq(mcpIdempotency.userId, ctx.userId), eq(mcpIdempotency.key, key)));
  if (hit) return hit.response as T;
  const res = await fn();
  await ctx.db
    .insert(mcpIdempotency)
    .values({
      userId: ctx.userId,
      key,
      tool,
      response: res as Record<string, unknown>,
      createdAt: Math.floor(Date.now() / 1000),
    })
    .onConflictDoNothing();
  return res;
}

/** Appends a reversible entry to `mcp_audit_log`. */
export async function recordMutation(
  ctx: QueryCtx,
  entry: {
    tool: string;
    entityType: string;
    entityId: string;
    before: unknown;
    after: unknown;
    reason?: string | null;
    actor?: string;
  },
): Promise<string> {
  const id = randomUUID();
  await ctx.db.insert(mcpAuditLog).values({
    userId: ctx.userId,
    id,
    ts: Math.floor(Date.now() / 1000),
    actor: entry.actor ?? "mcp",
    tool: entry.tool,
    entityType: entry.entityType,
    entityId: entry.entityId,
    before: (entry.before ?? null) as Record<string, unknown> | null,
    after: (entry.after ?? null) as Record<string, unknown> | null,
    reason: entry.reason?.trim() || null,
    reverted: false,
    revertedAt: null,
  });
  return id;
}

/** Fractional overlap relative to the shorter interval (0..1). */
export function overlapRatio(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  const inter = Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
  const shortest = Math.min(aEnd - aStart, bEnd - bStart);
  if (shortest <= 0) return 0;
  return inter / shortest;
}

export type ExerciseLike = {
  id: string;
  source: string;
  calories: number | null;
  distanceM: number | null;
  avgHrBpm: number | null;
  zoneDurations: Record<string, number> | null;
  steps: number | null;
  hasTelemetry?: boolean;
};

/** Heuristic richness score for picking the canonical workout during deduplication. */
export function richnessScore(e: ExerciseLike): number {
  let score = 0;
  const src = e.source.toUpperCase();
  if (src === "FITBIT") score += 40;
  else if (src === "GOOGLE") score += 30;
  else if (src === "MANUAL") score += 20;
  else if (src === "HEALTH_CONNECT") score += 10;
  if (e.hasTelemetry) score += 25;
  if (e.avgHrBpm != null) score += 20;
  if (e.calories != null && e.calories > 0) score += 15;
  if (e.zoneDurations && Object.keys(e.zoneDurations).length > 0) score += 15;
  if (e.distanceM != null && e.distanceM > 0) score += 10;
  if (e.steps != null && e.steps > 0) score += 5;
  return score;
}

export function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** ISO week key (YYYY-Www) for a YYYY-MM-DD local date. */
export function isoWeekKey(day: string): string {
  const dt = new Date(`${day}T12:00:00Z`);
  const dayNum = (dt.getUTCDay() + 6) % 7;
  dt.setUTCDate(dt.getUTCDate() - dayNum + 3);
  const firstThu = new Date(Date.UTC(dt.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((dt.getTime() - firstThu.getTime()) / 86_400_000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  return `${dt.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
