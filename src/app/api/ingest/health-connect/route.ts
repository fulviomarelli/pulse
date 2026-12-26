import { verifyBearerToken } from "@/server/apiTokens";
import { getDb } from "@/server/db";
import { HealthConnectPayload, ingestHealthConnect } from "@/server/ingest/healthConnect";
import { userTimeZone } from "@/server/profile";

export async function POST(req: Request) {
  const db = getDb();
  const userId = await verifyBearerToken(db, req.headers.get("authorization"));
  if (!userId) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers: { "cache-control": "no-store" } });
  }
  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return Response.json({ error: "Invalid body" }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  const checked = HealthConnectPayload.safeParse(parsedJson);
  if (!checked.success) {
    return Response.json(
      { error: "Validation failed", issues: checked.error.issues.slice(0, 10) },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }
  const tz = (await userTimeZone(db, userId)) ?? "UTC";
  const result = await ingestHealthConnect(db, userId, tz, checked.data, rawBody);
  return Response.json({ ok: true, result }, { status: 200, headers: { "cache-control": "no-store" } });
}
