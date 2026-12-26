"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import type { BloodPressureHistoryPoint } from "@/server/queries/bloodPressure"

const RANGES = [
  { key: "w", label: "W", days: 7 },
  { key: "m", label: "M", days: 30 },
  { key: "6m", label: "6M", days: 182 },
  { key: "1y", label: "1Y", days: 365 },
] as const

type RangeKey = (typeof RANGES)[number]["key"]

export function BpChart({ history, day, guideline }: { history: BloodPressureHistoryPoint[]; day: string; guideline: "aha" | "esh" }) {
  const [range, setRange] = React.useState<RangeKey>("m")
  const daysBack = RANGES.find((r) => r.key === range)!.days
  const cutoff = new Date(Date.parse(`${day}T12:00:00Z`) - (daysBack - 1) * 86_400_000).toISOString().slice(0, 10)
  const pts = history.filter((p) => p.day >= cutoff)

  const W = 680
  const H = 220
  const PAD = { l: 38, r: 14, t: 16, b: 26 }
  const iw = W - PAD.l - PAD.r
  const ih = H - PAD.t - PAD.b

  const allVals = pts.flatMap((p) => [p.systolic, p.diastolic])
  const minY = Math.min(50, ...(allVals.length ? allVals : [60])) - 5
  const maxY = Math.max(150, ...(allVals.length ? allVals : [140])) + 5
  const y = (v: number) => PAD.t + ((maxY - v) / Math.max(1, maxY - minY)) * ih
  const x = (i: number) => (pts.length <= 1 ? PAD.l + iw / 2 : PAD.l + (i / (pts.length - 1)) * iw)

  const sysLine = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.systolic).toFixed(1)}`).join(" ")
  const diaLine = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.diastolic).toFixed(1)}`).join(" ")
  const thresholds = guideline === "esh" ? [140, 120, 90, 80] : [140, 130, 120, 80]

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-rose-500" /> Systolic
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-sky-500" /> Diastolic
          </span>
        </div>
        <div className="inline-flex rounded-lg bg-secondary p-0.5 ring-1 ring-border">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => setRange(r.key)}
              className={cn("rounded-md px-2.5 py-1 text-xs font-medium", range === r.key ? "bg-background shadow-xs" : "text-muted-foreground")}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {pts.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted-foreground">No blood pressure readings in this window.</p>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} className="h-56 w-full overflow-visible" role="img" aria-label="Blood pressure trend chart">
          {thresholds.map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity="0.16" strokeDasharray="4 4" />
              <text x={PAD.l - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.55">
                {t}
              </text>
            </g>
          ))}
          {pts.length >= 2 && (
            <>
              <polyline fill="none" stroke="#f43f5e" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" points={sysLine} />
              <polyline fill="none" stroke="#0ea5e9" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" points={diaLine} />
            </>
          )}
          {pts.map((p, i) => (
            <g key={p.day}>
              <circle cx={x(i)} cy={y(p.systolic)} r={pts.length > 60 ? 2 : 3.5} fill="#f43f5e">
                <title>{`${p.day}: ${p.systolic}/${p.diastolic} mmHg (${p.count})`}</title>
              </circle>
              <circle cx={x(i)} cy={y(p.diastolic)} r={pts.length > 60 ? 2 : 3.5} fill="#0ea5e9">
                <title>{`${p.day}: ${p.systolic}/${p.diastolic} mmHg (${p.count})`}</title>
              </circle>
            </g>
          ))}
          <text x={PAD.l} y={H - 6} fontSize="10" fill="currentColor" opacity="0.55">
            {pts[0].day.slice(5)}
          </text>
          <text x={W - PAD.r} y={H - 6} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.55">
            {pts[pts.length - 1].day.slice(5)}
          </text>
        </svg>
      )}
    </div>
  )
}
