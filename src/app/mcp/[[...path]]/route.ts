import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

const FORWARD_HEADERS = [
  "authorization",
  "x-api-key",
  "content-type",
  "accept",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
] as const;

const RESPONSE_HEADERS = [
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
  "www-authenticate",
] as const;

async function proxyMcp(req: NextRequest, pathParts?: string[]) {
  const base = (process.env.PULSE_MCP_URL ?? "http://pulse-mcp:8000").replace(/\/$/, "");
  const suffix = pathParts?.length ? `/${pathParts.join("/")}` : "";
  const target = `${base}/mcp${suffix}${req.nextUrl.search}`;

  const headers = new Headers();
  for (const name of FORWARD_HEADERS) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }

  const hasBody = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers,
      body: hasBody ? req.body : undefined,
      // @ts-expect-error Node fetch supports duplex for streaming request bodies.
      duplex: hasBody ? "half" : undefined,
      redirect: "manual",
    });
  } catch {
    return new Response(JSON.stringify({ error: "Pulse MCP server unreachable" }), {
      status: 502,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }

  const outHeaders = new Headers();
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) outHeaders.set(name, value);
  }
  outHeaders.set("cache-control", "no-cache, no-transform");
  outHeaders.set("x-accel-buffering", "no");

  return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
}

type Ctx = { params: Promise<{ path?: string[] }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  return proxyMcp(req, (await ctx.params).path);
}

export async function POST(req: NextRequest, ctx: Ctx) {
  return proxyMcp(req, (await ctx.params).path);
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  return proxyMcp(req, (await ctx.params).path);
}

export async function OPTIONS(req: NextRequest, ctx: Ctx) {
  return proxyMcp(req, (await ctx.params).path);
}
