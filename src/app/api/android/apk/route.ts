import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";
import { getLatestAndroidApk } from "@/server/androidBuild";
import { requestUser } from "@/server/auth";

export async function GET(req: NextRequest) {
  const user = await requestUser(req);
  if (!user) return NextResponse.json({ error: "Signed out" }, { status: 401 });
  const apk = await getLatestAndroidApk();
  if (!apk) return NextResponse.json({ error: "No Android build available" }, { status: 404 });
  const stream = Readable.toWeb(createReadStream(apk.path)) as ReadableStream;
  return new Response(stream, {
    headers: {
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Disposition": `attachment; filename="${apk.filename}"`,
      "Content-Length": String(apk.sizeBytes),
      "Cache-Control": "no-store",
    },
  });
}
