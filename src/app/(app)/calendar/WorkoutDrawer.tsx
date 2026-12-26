"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { CheckCircle2, Download, ExternalLink, Link2, SkipForward, Undo2 } from "lucide-react"
import { toast } from "sonner"
import { activityHref } from "@/lib/url"
import {
  exportPlannedWorkoutAction,
  linkPlannedWorkoutAction,
  movePlannedWorkoutAction,
  setPlannedWorkoutStatusAction,
} from "@/server/actions/calendarHub"
import type {
  CalendarActivityVM,
  CalendarPlannedItemVM,
  CalendarReportVM,
  PlannedStepVM,
} from "@/server/queries/calendarHub"
import { CAPTION } from "@/components/metrics/primitives"
import { ResponsiveSheet } from "@/components/shells/ResponsiveSheet"
import { Button } from "@/components/ui/button"

const STEP_COLORS: Record<PlannedStepVM["kind"], string> = {
  warmup: "bg-sky-500/70",
  work: "bg-rose-500/85",
  recovery: "bg-emerald-500/70",
  cooldown: "bg-indigo-500/65",
}

function fmtSec(sec: number | undefined): string {
  if (!sec) return "—"
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m > 0 ? (s > 0 ? `${m}m${s}s` : `${m}m`) : `${s}s`
}

function expandSteps(steps: PlannedStepVM[]): PlannedStepVM[] {
  const out: PlannedStepVM[] = []
  for (const s of steps) {
    const rep = Math.max(1, Math.min(20, s.repeat ?? 1))
    for (let i = 0; i < rep; i++) out.push(s)
  }
  return out
}

export function WorkoutDrawer({
  item,
  dayActivities,
  open,
  onOpenChange,
}: {
  item: CalendarPlannedItemVM | null
  dayActivities: CalendarActivityVM[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const router = useRouter()
  const [busy, setBusy] = React.useState(false)
  const [moveDay, setMoveDay] = React.useState(item?.day ?? "")

  React.useEffect(() => {
    setMoveDay(item?.day ?? "")
  }, [item?.id, item?.day])

  if (!item) return null

  const expanded = expandSteps(item.steps)
  const totalSec = expanded.reduce((s, st) => s + (st.durationSec ?? 180), 0)

  const runAction = async (fn: () => Promise<{ ok: boolean; error?: string }>, okMsg: string, closeAfter = false) => {
    setBusy(true)
    const res = await fn()
    setBusy(false)
    if (!res.ok) return void toast.error(res.error ?? "Action failed")
    toast.success(okMsg)
    if (closeAfter) onOpenChange(false)
    router.refresh()
  }

  const doExport = async (format: "ics" | "zwo" | "tcx" | "json") => {
    setBusy(true)
    const res = await exportPlannedWorkoutAction({ plannedWorkoutId: item.id, format })
    setBusy(false)
    if (!res.ok) return void toast.error(res.error)
    const blob = new Blob([res.data.content], { type: res.data.contentType })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = res.data.filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
    toast.success(`Exported ${res.data.filename}`)
  }

  return (
    <ResponsiveSheet open={open} onOpenChange={onOpenChange} title={item.title} description={`${item.day} · ${item.type} · ${item.window} · ${item.priority}`}>
      <div className="space-y-5 pb-4">
        {/* Targets */}
        <div className="grid grid-cols-3 gap-2 rounded-xl bg-foreground/[0.04] p-3 text-center">
          <div>
            <p className={CAPTION}>Duration</p>
            <p className="font-numeric text-base font-bold tabular-nums">{item.targetDurationMin ? `${item.targetDurationMin}m` : "—"}</p>
          </div>
          <div>
            <p className={CAPTION}>Distance</p>
            <p className="font-numeric text-base font-bold tabular-nums">{item.targetDistanceKm ? `${item.targetDistanceKm} km` : "—"}</p>
          </div>
          <div>
            <p className={CAPTION}>Target strain</p>
            <p className="font-numeric text-base font-bold tabular-nums">
              {item.targetStrainMin != null || item.targetStrainMax != null
                ? `${item.targetStrainMin ?? 0}–${item.targetStrainMax ?? 21}`
                : "—"}
            </p>
          </div>
        </div>

        {/* Interval steps bar chart + list */}
        {expanded.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-bold tracking-[0.08em] text-foreground-secondary uppercase">Structured intervals</p>
            <div className="flex h-7 w-full overflow-hidden rounded-lg bg-muted">
              {expanded.map((st, idx) => (
                <div
                  key={idx}
                  title={`${st.kind} ${fmtSec(st.durationSec)}`}
                  style={{ width: `${Math.max(4, ((st.durationSec ?? 180) / Math.max(1, totalSec)) * 100)}%` }}
                  className={`${STEP_COLORS[st.kind]} border-r border-background/40 last:border-r-0`}
                />
              ))}
            </div>
            <ul className="divide-y divide-border rounded-xl border border-border text-xs">
              {item.steps.map((st, i) => (
                <li key={i} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="flex items-center gap-2 font-medium capitalize">
                    <span className={`size-2 rounded-full ${STEP_COLORS[st.kind]}`} />
                    {st.repeat && st.repeat > 1 ? `${st.repeat}× ` : ""}
                    {st.label || st.kind}
                  </span>
                  <span className="font-numeric text-right text-foreground-secondary tabular-nums">
                    {st.durationSec ? fmtSec(st.durationSec) : st.distanceM ? `${st.distanceM}m` : ""}
                    {st.targetType && (st.targetLow != null || st.targetHigh != null)
                      ? ` · ${st.targetType} ${st.targetLow ?? ""}${st.targetHigh != null ? `–${st.targetHigh}` : ""}`
                      : ""}
                    {st.gateCondition?.hrBelow ? ` · gate <${st.gateCondition.hrBelow}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Notes */}
        {(item.fuelingNotes || item.expectedRecoveryHours != null) && (
          <div className="space-y-1 rounded-xl bg-foreground/[0.04] p-3 text-sm">
            {item.expectedRecoveryHours != null && <p className={CAPTION}>Expected recovery: {item.expectedRecoveryHours} h</p>}
            {item.fuelingNotes && <p className="text-foreground-secondary">{item.fuelingNotes}</p>}
          </div>
        )}

        {/* Linked activity */}
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-xs font-bold tracking-[0.08em] text-foreground-secondary uppercase">Completed workout</p>
          {item.linkedActivity ? (
            <Link
              href={activityHref(item.linkedActivity.id)}
              className="flex items-center justify-between gap-2 rounded-xl bg-optimal/12 px-3 py-2.5 text-sm ring-1 ring-optimal/30 hover:bg-optimal/20"
            >
              <div>
                <p className="font-semibold">{item.linkedActivity.name}</p>
                <p className={CAPTION}>
                  {item.linkedActivity.durationMin}m
                  {item.linkedActivity.distanceKm != null ? ` · ${item.linkedActivity.distanceKm} km` : ""}
                  {item.linkedActivity.strain != null ? ` · Strain ${item.linkedActivity.strain}` : ""}
                  {item.durationDeltaMin != null ? ` (${item.durationDeltaMin >= 0 ? "+" : ""}${item.durationDeltaMin}m)` : ""}
                </p>
              </div>
              <ExternalLink className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          ) : (
            <div className="space-y-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                className="w-full"
                onClick={() => void runAction(() => linkPlannedWorkoutAction({ plannedWorkoutId: item.id }), "Activity linked")}
              >
                <Link2 className="size-3.5" /> Auto-match workout on {item.day}
              </Button>
              {dayActivities.length > 0 && (
                <div className="space-y-1">
                  {dayActivities.map((act) => (
                    <Button
                      key={act.id}
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      className="w-full justify-between text-xs"
                      onClick={() => void runAction(() => linkPlannedWorkoutAction({ plannedWorkoutId: item.id, activityId: act.id }), `Linked ${act.name}`)}
                    >
                      <span>{act.name}</span>
                      <span className="font-numeric text-muted-foreground tabular-nums">
                        {act.durationMin}m{act.strain != null ? ` · ${act.strain}` : ""}
                      </span>
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Status controls */}
        <div className="grid grid-cols-3 gap-2 border-t border-border pt-3">
          <Button
            size="sm"
            variant={item.status === "completed" ? "default" : "outline"}
            disabled={busy}
            onClick={() => void runAction(() => setPlannedWorkoutStatusAction({ id: item.id, status: "completed" }), "Marked completed")}
          >
            <CheckCircle2 className="size-3.5" /> Done
          </Button>
          <Button
            size="sm"
            variant={item.status === "skipped" ? "destructive" : "outline"}
            disabled={busy}
            onClick={() => void runAction(() => setPlannedWorkoutStatusAction({ id: item.id, status: "skipped" }), "Marked skipped")}
          >
            <SkipForward className="size-3.5" /> Skip
          </Button>
          <Button
            size="sm"
            variant={item.status === "planned" ? "secondary" : "outline"}
            disabled={busy}
            onClick={() => void runAction(() => setPlannedWorkoutStatusAction({ id: item.id, status: "planned" }), "Reset to planned")}
          >
            <Undo2 className="size-3.5" /> Plan
          </Button>
        </div>

        {/* Move day */}
        <div className="flex items-center gap-2 border-t border-border pt-3">
          <input
            type="date"
            value={moveDay}
            onChange={(e) => setMoveDay(e.target.value)}
            className="h-9 flex-1 rounded-lg border border-border bg-secondary px-2.5 text-sm"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !moveDay || moveDay === item.day}
            onClick={() => void runAction(() => movePlannedWorkoutAction({ id: item.id, day: moveDay }), `Moved to ${moveDay}`, true)}
          >
            Move day
          </Button>
        </div>

        {/* Export */}
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-xs font-bold tracking-[0.08em] text-foreground-secondary uppercase">Export workout</p>
          <div className="grid grid-cols-4 gap-1.5">
            {(["ics", "zwo", "tcx", "json"] as const).map((fmt) => (
              <Button key={fmt} size="sm" variant="outline" disabled={busy} onClick={() => void doExport(fmt)} className="uppercase">
                <Download className="size-3" /> {fmt}
              </Button>
            ))}
          </div>
        </div>
      </div>
    </ResponsiveSheet>
  )
}

export function ReportDrawer({
  report,
  open,
  onOpenChange,
}: {
  report: CalendarReportVM | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  if (!report) return null
  const summaryEntries = Object.entries(report.structuredSummary ?? {})
  return (
    <ResponsiveSheet open={open} onOpenChange={onOpenChange} title={report.title} description={`${report.kind} · ${report.periodStart} → ${report.periodEnd}`}>
      <div className="space-y-4 pb-4">
        {summaryEntries.length > 0 && (
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-foreground/[0.04] p-3 text-xs">
            {summaryEntries.slice(0, 6).map(([k, v]) => (
              <div key={k}>
                <p className={CAPTION}>{k}</p>
                <p className="truncate font-medium">{typeof v === "object" ? JSON.stringify(v) : String(v)}</p>
              </div>
            ))}
          </div>
        )}
        <pre className="whitespace-pre-wrap rounded-xl bg-muted/40 p-3 font-sans text-sm leading-relaxed text-foreground-secondary">
          {report.markdown}
        </pre>
      </div>
    </ResponsiveSheet>
  )
}
