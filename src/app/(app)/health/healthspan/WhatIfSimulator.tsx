"use client"

import { useMemo, useState } from "react"
import { RotateCcw, Sparkles } from "lucide-react"
import {
  assessFeasibility,
  evaluateHealthAgeFromSummary,
  type FeasibilityLevel,
  type WhatIfLeverKey,
  type WhatIfSimulation,
} from "@/core/algorithms/healthspan"
import { cn } from "@/lib/utils"
import { formatValue } from "@/lib/format"
import { CAPTION } from "@/components/metrics/primitives"
import { SectionShell } from "@/components/shells/SectionShell"

const LEVERS: { key: WhatIfLeverKey; label: string; unit: string; min: number; max: number; step: number }[] = [
  { key: "steps", label: "Daily steps", unit: "steps", min: 2000, max: 12000, step: 250 },
  { key: "azm", label: "Weekly AZM", unit: "min", min: 0, max: 550, step: 15 },
  { key: "sleepHours", label: "Sleep duration", unit: "h", min: 4.5, max: 9.5, step: 0.1 },
  { key: "restingHr", label: "Resting HR", unit: "bpm", min: 45, max: 95, step: 1 },
  { key: "bloodPressure", label: "Systolic BP", unit: "mmHg", min: 100, max: 165, step: 1 },
  { key: "vo2max", label: "VO2 max", unit: "ml/kg/min", min: 20, max: 70, step: 0.5 },
  { key: "strength", label: "Strength time", unit: "min/wk", min: 0, max: 120, step: 5 },
]

const FEASIBILITY_STYLE: Record<FeasibilityLevel, string> = {
  easy: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  moderate: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  ambitious: "bg-rose-500/15 text-rose-400 border-rose-500/30",
}

export function WhatIfSimulator({ sim }: { sim: WhatIfSimulation }) {
  const [overrides, setOverrides] = useState<Partial<Record<WhatIfLeverKey, number>>>({})
  const [activePathway, setActivePathway] = useState<string | null>(null)

  const live = useMemo(() => {
    const merged = { ...sim.summary, ...overrides }
    const evaluated = evaluateHealthAgeFromSummary(merged, sim.profile, sim.vo2maxSource)
    const projectedAge = evaluated?.pulseAge ?? sim.currentPulseAge
    const delta = projectedAge - sim.currentPulseAge
    const feasibility = assessFeasibility(overrides, sim.summary, sim.stats)
    return { projectedAge, delta, feasibility }
  }, [sim, overrides])

  const activeLevers = LEVERS.filter((l) => sim.summary[l.key] != null || l.key === "strength")

  return (
    <SectionShell
      variant="card"
      title="12-Week What-If Simulator"
      info={{
        title: "Counterfactual Coaching",
        body: "Inspired by Google SensorWM (arXiv:2611.08568v1): explore how sustainable habit changes shift your Pulse Age over 12 weeks, scored for feasibility against your own 6-month variability.",
      }}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background/40 p-4">
          <div className="space-y-0.5">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Projected Pulse Age</p>
            <div className="flex items-baseline gap-2.5 tabular-nums">
              <span className="text-3xl font-semibold">{formatValue("decimal1", live.projectedAge)}</span>
              <span
                className={cn(
                  "text-sm font-semibold",
                  live.delta < -0.05 ? "text-emerald-400" : live.delta > 0.05 ? "text-amber-400" : "text-muted-foreground",
                )}
              >
                {live.delta <= 0 ? "−" : "+"}
                {formatValue("decimal1", Math.abs(live.delta))} yr
              </span>
            </div>
            <p className={CAPTION}>Baseline: {formatValue("decimal1", sim.currentPulseAge)} yr</p>
          </div>
          <div className="flex items-center gap-2">
            <span className={cn("rounded-full border px-2.5 py-1 text-xs font-medium capitalize", FEASIBILITY_STYLE[live.feasibility])}>
              {live.feasibility} feasibility
            </span>
            {Object.keys(overrides).length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setOverrides({})
                  setActivePathway(null)
                }}
                className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <RotateCcw className="size-3" /> Reset
              </button>
            )}
          </div>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-3">
          {sim.pathways.map((p) => {
            const selected = activePathway === p.id
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setOverrides({ ...p.overrides })
                  setActivePathway(p.id)
                }}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors",
                  selected ? "border-primary bg-primary/10" : "border-border bg-background/30 hover:bg-accent/60",
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-sm font-semibold">
                    <Sparkles className="size-3.5 text-primary" /> {p.label}
                  </span>
                  <span className="text-xs font-semibold tabular-nums text-emerald-400">
                    {p.deltaFromCurrent <= 0 ? "−" : "+"}
                    {formatValue("decimal1", Math.abs(p.deltaFromCurrent))} yr
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">{p.description}</p>
                <span className={cn("mt-1 rounded-full border px-2 py-0.5 text-[11px] capitalize", FEASIBILITY_STYLE[p.feasibility])}>
                  {p.feasibility}
                </span>
              </button>
            )
          })}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {activeLevers.map((l) => {
            const baseVal = sim.summary[l.key] ?? (l.key === "strength" ? 0 : l.min)
            const val = overrides[l.key] ?? baseVal
            const changed = overrides[l.key] != null && Math.abs(overrides[l.key]! - baseVal) > 1e-4
            return (
              <label key={l.key} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className={cn("font-medium", changed ? "text-foreground" : "text-muted-foreground")}>{l.label}</span>
                  <span className="tabular-nums font-semibold">
                    {l.step < 1 ? val.toFixed(1) : Math.round(val)} {l.unit}
                  </span>
                </div>
                <input
                  type="range"
                  min={l.min}
                  max={l.max}
                  step={l.step}
                  value={Math.min(l.max, Math.max(l.min, val))}
                  onChange={(e) => {
                    const next = Number(e.target.value)
                    setActivePathway(null)
                    setOverrides((prev) => ({ ...prev, [l.key]: next }))
                  }}
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-border accent-primary"
                />
              </label>
            )
          })}
        </div>
      </div>
    </SectionShell>
  )
}
