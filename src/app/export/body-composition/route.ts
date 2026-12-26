import type { NextRequest } from "next/server";
import { requestUser } from "@/server/auth";
import { getDb } from "@/server/db";
import { bodyCompositionTable, download, formatOf, refuse, toCsv, toObjects } from "@/server/export";
import { ctxOf } from "@/server/queries/common";

export async function GET(req: NextRequest) {
  const user = await requestUser(req);
  if (!user) return refuse(401, "Signed out. Sign in again.");
  const format = formatOf(req);
  if (!format) return refuse(400, "format must be csv or json");
  const ctx = await ctxOf(getDb(), user.userId);
  const table = await bodyCompositionTable(ctx);
  return format === "csv"
    ? download(ctx, "body-composition", "csv", "text/csv; charset=utf-8", toCsv(table))
    : download(ctx, "body-composition", "json", "application/json", JSON.stringify({ timeZone: ctx.timeZone, readings: toObjects(table) }, null, 2));
}
