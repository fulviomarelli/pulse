"use client"

import * as React from "react"
import { cn } from "@/lib/utils"

const RANGES = [
  { key: "w", label: "W", days: 7 },
  { key: "m", label: "M", days: 30 },
  { key: "6m", label: "6M", days: 182 },
  { key: "1y", label: "1Y", days: 365 },
] as const

export function CalcMetricChart({ points, day, unit }: { points: { day: string; value: number }[]; day: string; unit: string }) {
  const [range, setRange] = React.useState<(typeof RANGES)[number]["key"]>("m")
  const daysBack = RANGES.find((r) => r.key === range)!.days
  const cutoff = new Date(Date.parse(`${day}T12:00:00Z`) - (daysBack - 1) * 86_400_000).toISOString().slice(0, 10)
  const pts = points.filter((p) => p.day >= cutoff)

  const W = 680
  const H = 200
  const PAD = { l: 44, r: 14, t: 16, b: 26 }
  const iw = W - PAD.l - PAD.r
  const ih = H - PAD.t - PAD.b

  const vals = pts.map((p) => p.value)
  const lo = vals.length ? Math.min(...vals) : 0
  const hi = vals.length ? Math.max(...vals) : 10
  const span = Math.max(0.5, hi - lo)
  const minY = lo - span * 0.1
  const maxY = hi + span * 0.1
  const y = (v: number) => PAD.t + ((maxY - v) / Math.max(1e-6, maxY - minY)) * ih
  const x = (i: number) => (pts.length <= 1 ? PAD.l + iw / 2 : PAD.l + (i / (pts.length - 1)) * iw)
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ")

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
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
        <p className="py-10 text-center text-sm text-muted-foreground">No data in this window.</p>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} className="h-52 w-full" role="img" aria-label="Metric trend chart">
          {[minY, (minY + maxY) / 2, maxY].map((t, idx) => (
            <g key={idx}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity="0.14" strokeDasharray="4 4" />
              <text x={PAD.l - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.55">
                {t.toFixed(Math.abs(t) < 10 ? 1 : 0)}
              </text>
            </g>
          ))}
          {pts.length >= 2 && <polyline fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" className="text-strain" points={line} />}
          {pts.map((p, i) => (
            <circle key={p.day} cx={x(i)} cy={y(p.value)} r={pts.length > 60 ? 2 : 3.5} className="fill-strain">
              <title>{`${p.day}: ${p.value} ${unit}`}</title>
            </circle>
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
