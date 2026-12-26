import { NextResponse, type NextRequest } from "next/server";
import { AgentToolError, dispatchAgentTool } from "@/server/agent/dispatch";
import { verifyBearerToken } from "@/server/apiTokens";
import { getDb } from "@/server/db";
import { ctxOf } from "@/server/queries/common";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ tool: string }> }) {
  const db = getDb();
  const userId = await verifyBearerToken(db, req.headers.get("authorization"));
  if (!userId) return NextResponse.json({ ok: false, code: "UNAUTHORIZED", error: "Invalid or missing Bearer token" }, { status: 401 });

  let body: unknown = {};
  const text = await req.text();
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return NextResponse.json({ ok: false, code: "VALIDATION_ERROR", error: "Invalid JSON body" }, { status: 400 });
    }
  }

  const { tool } = await params;
  try {
    const ctx = await ctxOf(db, userId);
    const data = await dispatchAgentTool(tool, body, ctx);
    return NextResponse.json({ ok: true, data }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    if (err instanceof AgentToolError) {
      return NextResponse.json({ ok: false, code: err.code, error: err.message }, { status: err.status, headers: { "cache-control": "no-store" } });
    }
    console.error("[agent] tool failed", tool, err instanceof Error ? err.message : String(err));
    return NextResponse.json({ ok: false, code: "INTERNAL_ERROR", error: "Tool execution failed" }, { status: 500, headers: { "cache-control": "no-store" } });
  }
}
