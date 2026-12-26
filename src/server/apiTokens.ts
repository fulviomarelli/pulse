// Per-user Bearer API tokens (SHA-256 hashed in DB) for Health Connect / personal ingest.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "./db";
import { apiTokens } from "./db/schema";

const PREFIX = "pulse_";

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** Creates a new random API token, stores only its SHA-256 hash and short prefix, and returns the raw secret once. */
export async function issueApiToken(db: Db, userId: number, name: string, nowS = Math.floor(Date.now() / 1000)) {
  const cleanName = name.trim().slice(0, 60) || "Android Health Connect";
  const raw = `${PREFIX}${randomBytes(32).toString("base64url")}`;
  const tokenHash = hashToken(raw);
  const tokenPrefix = raw.slice(0, 12);
  const [row] = await db
    .insert(apiTokens)
    .values({ userId, name: cleanName, tokenHash, tokenPrefix, createdAt: nowS })
    .returning({ id: apiTokens.id, name: apiTokens.name, tokenPrefix: apiTokens.tokenPrefix, createdAt: apiTokens.createdAt });
  return { ...row, token: raw };
}

export async function listUserApiTokens(db: Db, userId: number) {
  return db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      tokenPrefix: apiTokens.tokenPrefix,
      lastUsedAt: apiTokens.lastUsedAt,
      createdAt: apiTokens.createdAt,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.createdAt));
}

export async function revokeUserApiToken(db: Db, userId: number, id: number, nowS = Math.floor(Date.now() / 1000)): Promise<boolean> {
  const rows = await db
    .update(apiTokens)
    .set({ revokedAt: nowS })
    .where(and(eq(apiTokens.userId, userId), eq(apiTokens.id, id), isNull(apiTokens.revokedAt)))
    .returning({ id: apiTokens.id });
  return rows.length > 0;
}

/** Verifies a Bearer token from an Authorization header and returns its userId, or null. */
export async function verifyBearerToken(db: Db, authHeader: string | null, nowS = Math.floor(Date.now() / 1000)): Promise<number | null> {
  if (!authHeader) return null;
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const raw = m?.[1]?.trim();
  if (!raw || !raw.startsWith(PREFIX) || raw.length < 20) return null;
  const hash = hashToken(raw);
  const [row] = await db
    .select({ id: apiTokens.id, userId: apiTokens.userId, tokenHash: apiTokens.tokenHash })
    .from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, hash), isNull(apiTokens.revokedAt)));
  if (!row) return null;
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(row.tokenHash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  await db.update(apiTokens).set({ lastUsedAt: nowS }).where(eq(apiTokens.id, row.id));
  return row.userId;
}
