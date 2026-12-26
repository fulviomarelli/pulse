"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, FileText, ShieldAlert, Target } from "lucide-react"
import { cn } from "@/lib/utils"
import { activityHref } from "@/lib/url"
import type {
  CalendarDayVM,
  CalendarHubVM,
  CalendarPlannedItemVM,
  CalendarReportVM,
  CalendarWeekVM,
} from "@/server/queries/calendarHub"
import { CAPTION } from "@/components/metrics/primitives"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { ReportDrawer, WorkoutDrawer } from "./WorkoutDrawer"

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

const REC_DOT = {
  green: "bg-optimal",
  yellow: "bg-warning",
  red: "bg-recovery-red",
} as const

const STATE_STYLE = {
  completed: "bg-optimal/12 ring-1 ring-optimal/35 text-foreground",
  partial: "bg-warning/15 ring-1 ring-warning/40 text-foreground",
  skipped: "bg-recovery-red/12 ring-1 ring-recovery-red/35 text-foreground-secondary line-through decoration-recovery-red/50",
  planned: "bg-strain/12 ring-1 ring-strain/35 text-foreground",
} as const

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number)
  const d = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`
}

function monthTitle(month: string): string {
  const [y, m] = month.split("-").map(Number)
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)))
}

function WeeklySummary({ week, targets, onOpenReport }: { week: CalendarWeekVM; targets: CalendarHubVM["targets"]; onOpenReport: (r: CalendarReportVM) => void }) {
  const s = week.summary
  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-foreground/[0.04] p-2.5 text-[11px] leading-4">
      <div className="flex items-baseline justify-between gap-1 font-semibold">
        <span>{week.weekStart.slice(5)}</span>
        <span className="font-numeric tabular-nums text-strain-text">Strain {s.weeklyStrain}</span>
      </div>
      <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-muted-foreground tabular-nums">
        <span>Time</span>
        <span className="text-right font-numeric text-foreground">
          {s.actualMin}m{s.plannedMin > 0 ? ` / ${s.plannedMin}m` : ""}
        </span>
        <span>Dist</span>
        <span className="text-right font-numeric text-foreground">
          {s.actualKm}km{s.plannedKm > 0 ? ` / ${s.plannedKm}km` : ""}
        </span>
        <span>Z1–3</span>
        <span className="text-right font-numeric text-foreground">
          {s.z13Min}/{targets.zone13MinTarget}m
        </span>
        <span>Z4–5</span>
        <span className="text-right font-numeric text-foreground">
          {s.z45Min}/{targets.zone45MinTarget}m
        </span>
        <span>Strength</span>
        <span className="text-right font-numeric text-foreground">
          {s.strengthMin}/{targets.strengthMinTarget}m
        </span>
        <span>Rec / Slp</span>
        <span className="text-right font-numeric text-foreground">
          {s.avgRecovery != null ? `${s.avgRecovery}%` : "—"} · {s.avgSleepHours != null ? `${s.avgSleepHours}h` : "—"}
        </span>
      </div>
      {week.reports.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1 border-t border-border pt-1.5">
          {week.reports.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => onOpenReport(r)}
              className="inline-flex max-w-full items-center gap-1 rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium hover:bg-foreground/[0.08]"
            >
              <FileText className="size-2.5 shrink-0" />
              <span className="truncate">{r.title}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function DayCell({
  day,
  onSelectItem,
  compact = false,
}: {
  day: CalendarDayVM
  onSelectItem: (item: CalendarPlannedItemVM, acts: CalendarDayVM["extraActivities"]) => void
  compact?: boolean
}) {
  const allDayActs = [...day.items.flatMap((i) => (i.linkedActivity ? [i.linkedActivity] : [])), ...day.extraActivities]
  return (
    <div
      className={cn(
        "flex flex-col gap-1 rounded-xl p-2 ring-1 ring-border transition-colors",
        compact ? "min-h-0" : "min-h-[126px]",
        day.inMonth ? "bg-card" : "bg-muted/25 opacity-70",
        day.isToday && "ring-2 ring-strain",
      )}
    >
      <div className="flex items-center justify-between gap-1 text-[11px]">
        <span className={cn("font-numeric font-semibold tabular-nums", day.isToday && "text-strain-text")}>
          {Number(day.day.slice(8))}
          {compact && <span className="ml-1 text-muted-foreground font-normal">{WEEKDAYS[(new Date(`${day.day}T12:00:00Z`).getUTCDay() + 6) % 7]}</span>}
        </span>
        <span className="flex items-center gap-1.5 text-[10px] text-muted-foreground tabular-nums">
          {day.recovery != null && (
            <span className="inline-flex items-center gap-0.5 font-numeric">
              <span className={cn("size-1.5 rounded-full", day.recoveryBand ? REC_DOT[day.recoveryBand] : "bg-muted-foreground")} />
              {day.recovery}%
            </span>
          )}
          {day.sleepHours != null && <span className="font-numeric">{day.sleepHours}h</span>}
          {day.strain != null && <span className="font-numeric text-strain-text">{day.strain}</span>}
        </span>
      </div>

      {/* Planned + linked actual unified cards */}
      {day.items.map((it) => (
        <button
          key={it.id}
          type="button"
          onClick={() => onSelectItem(it, allDayActs)}
          className={cn("w-full rounded-lg px-2 py-1 text-left text-[11px] leading-tight transition-opacity hover:opacity-90", STATE_STYLE[it.state])}
        >
          <p className="flex items-center gap-1 truncate font-semibold">
            {it.priority === "key" && <span className="size-1.5 shrink-0 rounded-full bg-current opacity-80" />}
            <span className="truncate">{it.title}</span>
          </p>
          <p className="truncate font-numeric text-[10px] text-muted-foreground tabular-nums">
            {it.linkedActivity ? `${it.linkedActivity.durationMin}m` : it.targetDurationMin ? `${it.targetDurationMin}m` : it.type}
            {it.durationDeltaMin != null ? ` (${it.durationDeltaMin >= 0 ? "+" : ""}${it.durationDeltaMin}m)` : ""}
            {it.window !== "any" ? ` · ${it.window}` : ""}
          </p>
        </button>
      ))}

      {/* Extra unlinked completed activities */}
      {day.extraActivities.map((act) => (
        <Link
          key={act.id}
          href={activityHref(act.id)}
          className="block truncate rounded-md bg-foreground/[0.05] px-1.5 py-0.5 text-[10px] leading-4 text-foreground-secondary hover:bg-foreground/[0.1]"
        >
          <span className="font-medium text-foreground">{act.name}</span>{" "}
          <span className="font-numeric tabular-nums">
            {act.durationMin}m{act.strain != null ? ` · ${act.strain}` : ""}
          </span>
        </Link>
      ))}
    </div>
  )
}

export function CalendarView({ vm, initialView }: { vm: CalendarHubVM; initialView: "month" | "week" }) {
  const router = useRouter()
  const [view, setView] = React.useState<"month" | "week">(initialView)
  const [selectedItem, setSelectedItem] = React.useState<{ item: CalendarPlannedItemVM; acts: CalendarDayVM["extraActivities"] } | null>(null)
  const [selectedReport, setSelectedReport] = React.useState<CalendarReportVM | null>(null)
  const [showValidation, setShowValidation] = React.useState(false)

  React.useEffect(() => {
    if (typeof window !== "undefined" && window.innerWidth < 1024 && initialView === "month") {
      setView("week")
    }
  }, [initialView])

  const nav = (month: string, planId?: string | null) => {
    const p = new URLSearchParams()
    p.set("m", month)
    if (view === "week") p.set("v", "week")
    if (planId && planId !== vm.selectedPlan?.id) p.set("plan", planId)
    else if (vm.selectedPlan && planId !== "all") p.set("plan", vm.selectedPlan.id)
    if (planId === "all") p.set("plan", "all")
    router.push(`/calendar?${p.toString()}`)
  }

  const currentWeekIdx = Math.max(0, vm.weeks.findIndex((w) => w.days.some((d) => d.isToday)))
  const [weekIdx, setWeekIdx] = React.useState(currentWeekIdx)
  React.useEffect(() => setWeekIdx(currentWeekIdx), [vm.month, currentWeekIdx])

  const visibleWeeks = view === "week" ? [vm.weeks[weekIdx] ?? vm.weeks[0]].filter(Boolean) : vm.weeks

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button size="icon-sm" variant="outline" aria-label="Previous month" onClick={() => nav(shiftMonth(vm.month, -1))}>
            <ChevronLeft className="size-4" />
          </Button>
          <h2 className="min-w-36 text-center text-lg font-semibold">{monthTitle(vm.month)}</h2>
          <Button size="icon-sm" variant="outline" aria-label="Next month" onClick={() => nav(shiftMonth(vm.month, 1))}>
            <ChevronRight className="size-4" />
          </Button>
          <Button size="sm" variant="ghost" onClick={() => nav(vm.today.slice(0, 7))}>
            Today
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {vm.plans.length > 0 && (
            <select
              aria-label="Training plan"
              value={vm.selectedPlan?.id ?? "all"}
              onChange={(e) => nav(vm.month, e.target.value)}
              className="h-9 rounded-lg border border-border bg-secondary px-2.5 text-sm"
            >
              <option value="all">All plans</option>
              {vm.plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.status})
                </option>
              ))}
            </select>
          )}
          <div className="inline-flex rounded-lg bg-secondary p-0.5 ring-1 ring-border">
            <button
              type="button"
              onClick={() => setView("month")}
              className={cn("rounded-md px-2.5 py-1 text-xs font-medium", view === "month" ? "bg-background shadow-xs" : "text-muted-foreground")}
            >
              Month
            </button>
            <button
              type="button"
              onClick={() => setView("week")}
              className={cn("rounded-md px-2.5 py-1 text-xs font-medium", view === "week" ? "bg-background shadow-xs" : "text-muted-foreground")}
            >
              Week
            </button>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link href="/goals">
              <Target className="size-3.5" /> Goals
            </Link>
          </Button>
        </div>
      </div>

      {/* Active injuries & validation bar */}
      {(vm.activeInjuries.length > 0 || vm.validation) && (
        <div className="flex flex-wrap items-center gap-2">
          {vm.activeInjuries.map((inj) => (
            <span key={inj.id} className="inline-flex items-center gap-1.5 rounded-full bg-recovery-red/12 px-2.5 py-1 text-xs font-medium text-recovery-red-text ring-1 ring-recovery-red/25">
              <ShieldAlert className="size-3.5" />
              {inj.area} ({inj.severity}/10)
            </span>
          ))}
          {vm.validation && (
            <button
              type="button"
              onClick={() => setShowValidation((v) => !v)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1",
                vm.validation.errors.length > 0
                  ? "bg-recovery-red/12 text-recovery-red-text ring-recovery-red/30"
                  : vm.validation.warnings.length > 0
                    ? "bg-warning/15 text-warning-text ring-warning/30"
                    : "bg-optimal/12 text-optimal-text ring-optimal/30",
              )}
            >
              {vm.validation.errors.length > 0 || vm.validation.warnings.length > 0 ? (
                <AlertTriangle className="size-3.5" />
              ) : (
                <CheckCircle2 className="size-3.5" />
              )}
              Plan check: {vm.validation.errors.length} err · {vm.validation.warnings.length} warn
              {vm.validation.projectedAcwr != null ? ` · ACWR ${vm.validation.projectedAcwr}` : ""}
            </button>
          )}
        </div>
      )}

      {showValidation && vm.validation && (vm.validation.errors.length > 0 || vm.validation.warnings.length > 0) && (
        <Card className="space-y-1.5 p-3 text-xs">
          {vm.validation.errors.map((e, i) => (
            <p key={`e${i}`} className="text-recovery-red-text">
              <strong>{e.code}:</strong> {e.message}
            </p>
          ))}
          {vm.validation.warnings.map((w, i) => (
            <p key={`w${i}`} className="text-warning-text">
              <strong>{w.code}:</strong> {w.message}
            </p>
          ))}
        </Card>
      )}

      {/* Week selector when in week mode */}
      {view === "week" && vm.weeks.length > 1 && (
        <div className="flex items-center justify-between gap-2">
          <Button size="sm" variant="outline" disabled={weekIdx <= 0} onClick={() => setWeekIdx((i) => Math.max(0, i - 1))}>
            <ChevronLeft className="size-4" /> Prev week
          </Button>
          <span className={CAPTION}>
            {vm.weeks[weekIdx]?.weekStart} → {vm.weeks[weekIdx]?.weekEnd}
          </span>
          <Button size="sm" variant="outline" disabled={weekIdx >= vm.weeks.length - 1} onClick={() => setWeekIdx((i) => Math.min(vm.weeks.length - 1, i + 1))}>
            Next week <ChevronRight className="size-4" />
          </Button>
        </div>
      )}

      {/* Desktop Month Grid (7 days + Weekly summary column) */}
      {view === "month" ? (
        <div className="overflow-x-auto pb-2">
          <div className="min-w-[980px] space-y-2">
            <div className="grid grid-cols-[repeat(7,minmax(0,1fr))_190px] gap-2 px-1 text-[11px] font-bold tracking-[0.08em] text-muted-foreground uppercase">
              {WEEKDAYS.map((d) => (
                <span key={d}>{d}</span>
              ))}
              <span>Summary</span>
            </div>
            {visibleWeeks.map((week) => (
              <div key={week.weekStart} className="space-y-1">
                {week.phaseName && (
                  <div className="rounded-md bg-strain/10 px-2.5 py-0.5 text-[11px] font-medium text-strain-text">
                    {week.phaseName}
                    {week.phaseFocus ? ` · ${week.phaseFocus}` : ""}
                  </div>
                )}
                <div className="grid grid-cols-[repeat(7,minmax(0,1fr))_190px] gap-2">
                  {week.days.map((day) => (
                    <DayCell key={day.day} day={day} onSelectItem={(item, acts) => setSelectedItem({ item, acts })} />
                  ))}
                  <WeeklySummary week={week} targets={vm.targets} onOpenReport={setSelectedReport} />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* Mobile / Week Agenda View */
        <div className="space-y-3">
          {visibleWeeks.map((week) => (
            <div key={week.weekStart} className="space-y-2.5">
              {week.phaseName && (
                <div className="rounded-md bg-strain/10 px-3 py-1 text-xs font-medium text-strain-text">
                  {week.phaseName}
                  {week.phaseFocus ? ` · ${week.phaseFocus}` : ""}
                </div>
              )}
              <WeeklySummary week={week} targets={vm.targets} onOpenReport={setSelectedReport} />
              <div className="grid gap-2">
                {week.days.map((day) => (
                  <DayCell key={day.day} day={day} compact onSelectItem={(item, acts) => setSelectedItem({ item, acts })} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <WorkoutDrawer
        item={selectedItem?.item ?? null}
        dayActivities={selectedItem?.acts ?? []}
        open={selectedItem !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedItem(null)
        }}
      />
      <ReportDrawer
        report={selectedReport}
        open={selectedReport !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedReport(null)
        }}
      />
    </div>
  )
}
