import { stat } from "node:fs/promises";
import path from "node:path";

export type AndroidBuildInfo = {
  path: string;
  filename: string;
  variant: "release" | "debug";
  sizeBytes: number;
  updatedAt: number;
};

export type AndroidBuildSummary = Omit<AndroidBuildInfo, "path">;

function variantOf(filePath: string): "release" | "debug" {
  return /(^|[-_/])release([-_/.]|$)/i.test(filePath) ? "release" : "debug";
}

function candidatePaths(): string[] {
  const cwd = process.cwd();
  const custom = process.env.ANDROID_APK_PATH?.trim();
  const out: string[] = [];
  if (custom) {
    if (custom.toLowerCase().endsWith(".apk")) out.push(custom);
    else {
      out.push(path.join(custom, "release/app-release.apk"));
      out.push(path.join(custom, "debug/app-debug.apk"));
    }
  }
  out.push(
    path.join(cwd, "apk/release/app-release.apk"),
    path.join(cwd, "apk/debug/app-debug.apk"),
    path.join(cwd, "mobile/android/app/build/outputs/apk/release/app-release.apk"),
    path.join(cwd, "mobile/android/app/build/outputs/apk/debug/app-debug.apk"),
  );
  return [...new Set(out)];
}

export async function getLatestAndroidApk(): Promise<AndroidBuildInfo | null> {
  let latest: AndroidBuildInfo | null = null;
  for (const filePath of candidatePaths()) {
    try {
      const info = await stat(filePath);
      if (!info.isFile()) continue;
      if (!latest || info.mtimeMs > latest.updatedAt) {
        const variant = variantOf(filePath);
        latest = {
          path: filePath,
          filename: `pulse-android-${variant}.apk`,
          variant,
          sizeBytes: info.size,
          updatedAt: info.mtimeMs,
        };
      }
    } catch {
      // Missing or unreadable candidate; check the next path.
    }
  }
  return latest;
}
