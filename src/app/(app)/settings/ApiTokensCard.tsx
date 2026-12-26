"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Copy, Download, KeyRound, Plus, RefreshCw, ShieldCheck, Smartphone, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { ago } from "@/lib/format"
import type { AndroidBuildSummary } from "@/server/androidBuild"
import { createApiToken, revokeApiToken } from "@/server/actions/apiTokens"
import { CAPTION } from "@/components/metrics/primitives"
import { SectionShell } from "@/components/shells/SectionShell"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

export type ApiTokenSummary = {
  id: number
  name: string
  tokenPrefix: string
  lastUsedAt: number | null
  createdAt: number
  revokedAt: number | null
}

type NativeHcStatus = {
  available: boolean
  configured: boolean
  serverUrl: string
  lastSyncMs: number
  grantedCount: number
  requiredCount: number
  allGranted: boolean
}

type NativeBridge = {
  postMessage: (msg: string) => void
  onmessage: ((ev: { data: string }) => void) | null
}

declare global {
  interface Window {
    PulseHealthConnect?: NativeBridge
  }
}

function callNativeHc<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const bridge = typeof window !== "undefined" ? window.PulseHealthConnect : undefined
    if (!bridge) return reject(new Error("Health Connect bridge unavailable"))
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const prev = bridge.onmessage
    const timer = window.setTimeout(() => {
      bridge.onmessage = prev
      reject(new Error("Health Connect request timed out"))
    }, 60_000)
    bridge.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { id?: string; ok?: boolean; data?: T; error?: string }
        if (msg.id !== id) {
          prev?.(ev)
          return
        }
        window.clearTimeout(timer)
        bridge.onmessage = prev
        if (msg.ok) resolve(msg.data as T)
        else reject(new Error(msg.error || "Health Connect action failed"))
      } catch {
        prev?.(ev)
      }
    }
    bridge.postMessage(JSON.stringify({ id, action, payload }))
  })
}

export function ApiTokensCard({
  tokens,
  now,
  endpoint,
  mcpEndpoint,
  androidBuild = null,
}: {
  tokens: ApiTokenSummary[]
  now: number
  endpoint: string
  mcpEndpoint?: string
  androidBuild?: AndroidBuildSummary | null
}) {
  const router = useRouter()
  const [name, setName] = React.useState("")
  const [creating, setCreating] = React.useState(false)
  const [revealed, setRevealed] = React.useState<string | null>(null)
  const [nativeAvailable, setNativeAvailable] = React.useState(false)
  const [hcStatus, setHcStatus] = React.useState<NativeHcStatus | null>(null)
  const [hcBusy, setHcBusy] = React.useState<"connect" | "perms" | "sync" | null>(null)

  const loadNativeStatus = React.useCallback(async () => {
    try {
      const s = await callNativeHc<NativeHcStatus>("getStatus")
      setHcStatus(s)
    } catch {
      // Ignore bridge status errors until user triggers an action.
    }
  }, [])

  React.useEffect(() => {
    if (typeof window !== "undefined" && window.PulseHealthConnect) {
      setNativeAvailable(true)
      void loadNativeStatus()
    }
  }, [loadNativeStatus])

  const connectPhone = async () => {
    setHcBusy("connect")
    try {
      const res = await createApiToken({ name: "Android Health Connect" })
      if (!res.ok) return void toast.error(res.error)
      await callNativeHc("configure", { serverUrl: window.location.origin, apiToken: res.data.token })
      toast.success("Phone connected — background sync scheduled")
      await loadNativeStatus()
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to connect phone")
    } finally {
      setHcBusy(null)
    }
  }

  const grantPermissions = async () => {
    setHcBusy("perms")
    try {
      const res = await callNativeHc<{ granted: boolean; count: number; required: number }>("requestPermissions")
      toast.success(res.granted ? `All ${res.count} permissions granted` : `Granted ${res.count}/${res.required} permissions`)
      await loadNativeStatus()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Permission request failed")
    } finally {
      setHcBusy(null)
    }
  }

  const syncPhoneNow = async () => {
    setHcBusy("sync")
    try {
      const res = await callNativeHc<{ ok: boolean; bpCount?: number; bcCount?: number; exCount?: number; lastSyncMs: number }>("syncNow", { lookbackDays: 180 })
      if (res.ok) toast.success(`Synced: ${res.bpCount ?? 0} BP, ${res.bcCount ?? 0} body, ${res.exCount ?? 0} workouts`)
      await loadNativeStatus()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Sync failed")
    } finally {
      setHcBusy(null)
    }
  }

  const openHcSettings = async () => {
    try {
      await callNativeHc("openSettings")
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not open Health Connect settings")
    }
  }

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreating(true)
    const res = await createApiToken({ name: name.trim() || "Android Health Connect" })
    setCreating(false)
    if (!res.ok) return void toast.error(res.error)
    setRevealed(res.data.token)
    setName("")
    toast.success("API token created — copy it now")
    router.refresh()
  }

  const revoke = async (id: number) => {
    const res = await revokeApiToken({ id })
    if (!res.ok) return void toast.error(res.error)
    toast.success("Token revoked")
    router.refresh()
  }

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success("Copied")
    } catch {
      toast.error("Copy failed")
    }
  }

  const active = tokens.filter((t) => t.revokedAt === null)

  return (
    <SectionShell variant="card" level={2} id="api-tokens" title="Health Connect & API tokens">
      <p className="max-w-[65ch] text-[14px] leading-5 text-pretty text-foreground-secondary">
        Use a Bearer token to sync blood pressure, body composition and workout telemetry from Android Health Connect to{" "}
        <code className="rounded bg-muted px-1 py-0.5 text-xs">{endpoint}</code>.
      </p>

      {nativeAvailable && (
        <div className="mt-4 space-y-3 rounded-xl bg-foreground/[0.04] p-3 ring-1 ring-border">
          <div className="flex items-start gap-2.5">
            <Smartphone aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground-secondary" />
            <div className="min-w-0 flex-1">
              <p className="text-[14px] leading-5 font-semibold">Android Health Connect (this device)</p>
              <p className={CAPTION}>
                {!hcStatus
                  ? "Checking Health Connect…"
                  : !hcStatus.available
                    ? "Health Connect is not available on this device."
                    : `${hcStatus.configured ? "Connected" : "Not connected"} · permissions ${hcStatus.grantedCount}/${hcStatus.requiredCount} · ${hcStatus.lastSyncMs > 0 ? `synced ${ago(hcStatus.lastSyncMs, now)}` : "never synced"}`}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button size="sm" variant={hcStatus?.configured ? "outline" : "default"} disabled={hcBusy !== null} onClick={() => void connectPhone()}>
              {hcBusy === "connect" ? "Connecting…" : hcStatus?.configured ? "Reconnect phone" : "Connect this phone"}
            </Button>
            <Button size="sm" variant="outline" disabled={hcBusy !== null} onClick={() => void grantPermissions()}>
              <ShieldCheck aria-hidden className="size-3.5" /> {hcBusy === "perms" ? "Opening…" : "Permissions"}
            </Button>
            <Button size="sm" variant="outline" disabled={hcBusy !== null || !hcStatus?.configured} onClick={() => void syncPhoneNow()}>
              <RefreshCw aria-hidden className={hcBusy === "sync" ? "size-3.5 animate-spin" : "size-3.5"} /> {hcBusy === "sync" ? "Syncing…" : "Sync now"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void openHcSettings()}>
              HC settings
            </Button>
          </div>
        </div>
      )}

      {androidBuild && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-foreground/[0.04] p-3">
          <div className="min-w-0">
            <p className="text-[14px] leading-5 font-semibold">Android app ({androidBuild.variant})</p>
            <p className={CAPTION}>
              {(androidBuild.sizeBytes / (1024 * 1024)).toFixed(1)} MB · updated {ago(androidBuild.updatedAt, now)}
            </p>
          </div>
          <Button asChild size="sm" variant="outline">
            <a href="/api/android/apk" download={androidBuild.filename}>
              <Download aria-hidden className="size-3.5" /> Download APK
            </a>
          </Button>
        </div>
      )}

      {mcpEndpoint && (
        <div className="mt-3 rounded-xl bg-foreground/[0.04] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-[14px] leading-5 font-semibold">MCP server (FastMCP)</p>
              <p className={CAPTION}>
                <code className="rounded bg-muted px-1 py-0.5 text-xs">{mcpEndpoint}</code> · 63 tools · 8 resources · 4 prompts
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={() => void copy(mcpEndpoint)}>
              <Copy aria-hidden className="size-3.5" /> Copy URL
            </Button>
          </div>
          <details className="mt-2">
            <summary className="cursor-pointer text-[13px] text-foreground-secondary hover:text-foreground">Client JSON config</summary>
            <pre className="mt-2 overflow-x-auto rounded bg-muted p-2 text-xs">{JSON.stringify(
              { mcpServers: { pulse: { url: mcpEndpoint, headers: { Authorization: "Bearer pulse_YOUR_TOKEN" } } } },
              null,
              2,
            )}</pre>
          </details>
        </div>
      )}

      <form onSubmit={(e) => void create(e)} className="mt-4 flex gap-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Android phone" className="flex-1" />
        <Button type="submit" disabled={creating}>
          <Plus aria-hidden className="size-4" /> Create
        </Button>
      </form>

      {revealed && (
        <div role="status" className="mt-3 rounded-xl bg-foreground/[0.04] p-3">
          <p className="text-[13px] font-semibold">Copy this token now — it won’t be shown again.</p>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1.5 text-xs">{revealed}</code>
            <Button size="sm" variant="outline" onClick={() => void copy(revealed)}>
              <Copy aria-hidden className="size-3.5" /> Copy
            </Button>
          </div>
        </div>
      )}

      <ul className="mt-4 divide-y divide-border border-t border-border">
        {active.length ? (
          active.map((t) => (
            <li key={t.id} className="flex min-h-12 items-center gap-3 py-2">
              <KeyRound aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] leading-5 font-medium">{t.name}</p>
                <p className={CAPTION}>
                  <code>{t.tokenPrefix}…</code> · {t.lastUsedAt ? `used ${ago(t.lastUsedAt * 1000, now)}` : "never used"}
                </p>
              </div>
              <Button size="icon-sm" variant="ghost" aria-label={`Revoke ${t.name}`} onClick={() => void revoke(t.id)}>
                <Trash2 aria-hidden className="size-4 text-muted-foreground" />
              </Button>
            </li>
          ))
        ) : (
          <li className="py-3">
            <p className={CAPTION}>No active tokens yet.</p>
          </li>
        )}
      </ul>
    </SectionShell>
  )
}
