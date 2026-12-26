"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Copy, Download, KeyRound, Plus, Trash2 } from "lucide-react"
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
                <code className="rounded bg-muted px-1 py-0.5 text-xs">{mcpEndpoint}</code> · 29 tools · 6 resources · 4 prompts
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
