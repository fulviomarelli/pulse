import { connection } from "next/server"
import { formatBloodPressure } from "@/core/scoring/bloodPressure"
import { cn } from "@/lib/utils"
import { getBloodPressureDetail } from "@/server/queries/bloodPressure"
import { CAPTION, StatusChip } from "@/components/metrics/primitives"
import { DetailShell } from "@/components/shells/DetailShell"
import { SectionShell } from "@/components/shells/SectionShell"
import { Card } from "@/components/ui/card"
import { pageDay, type SearchParams } from "../../_lib/day"
import { BloodPressureCard } from "../../health/monitor/BloodPressureCard"
import { BpChart } from "./BpChart"

export const metadata = { title: "Blood pressure", description: "Systolic and diastolic blood pressure trend, category distribution, and readings." }

const BAR_TONE = {
  optimal: "bg-optimal",
  warning: "bg-warning",
  alert: "bg-recovery-red",
  neutral: "bg-muted-foreground",
} as const

export default async function BloodPressureMetricPage({ searchParams }: PageProps<"/metric/blood_pressure">) {
  await connection()
  const { d, ctx } = await pageDay(searchParams as SearchParams, "/metric/blood_pressure")
  const vm = await getBloodPressureDetail(d, ctx)
  const latest = vm.summary.latest
  const distTotal = vm.distribution30d.reduce((s, r) => s + r.count, 0)

  return (
    <DetailShell
      title="Blood pressure"
      subtitle={`${vm.guideline === "esh" ? "ESH 2023" : "AHA/ACC 2017"} guideline`}
      backHref="/health/monitor"
      dateSwitcher={{ mode: "day" }}
      hero={
        <div className="space-y-2 py-1 text-center">
          <p className="font-numeric text-[52px] leading-none font-bold tabular-nums">
            {latest ? formatBloodPressure(latest.systolic, latest.diastolic) : "--/--"}
            <span className="ml-2 text-lg font-medium text-muted-foreground">mmHg</span>
          </p>
          {latest && (
            <div className="flex items-center justify-center gap-2">
              <StatusChip tone={latest.category.tone}>{latest.category.label}</StatusChip>
              <span className={CAPTION}>
                {latest.day} {latest.time}
                {latest.pulseBpm != null ? ` · ${latest.pulseBpm} bpm` : ""}
              </span>
            </div>
          )}
        </div>
      }
      primary={
        <div className="space-y-4">
          <SectionShell variant="card" title="Trend">
            <BpChart history={vm.history} day={d} guideline={vm.guideline} />
          </SectionShell>

          <div className="grid gap-3 sm:grid-cols-3">
            <Card className="p-4">
              <p className={CAPTION}>7-day average</p>
              <p className="mt-1 font-numeric text-2xl font-bold tabular-nums">
                {vm.summary.avg7d ? `${vm.summary.avg7d.systolic}/${vm.summary.avg7d.diastolic}` : "--/--"}
              </p>
              <p className={CAPTION}>{vm.summary.avg7d ? `${vm.summary.avg7d.count} readings` : "No readings"}</p>
            </Card>
            <Card className="p-4">
              <p className={CAPTION}>30-day average</p>
              <p className="mt-1 font-numeric text-2xl font-bold tabular-nums">
                {vm.summary.avg30d ? `${vm.summary.avg30d.systolic}/${vm.summary.avg30d.diastolic}` : "--/--"}
              </p>
              <p className={CAPTION}>{vm.summary.avg30d ? `${vm.summary.avg30d.count} readings` : "No readings"}</p>
            </Card>
            <Card className="p-4">
              <p className={CAPTION}>Selected day</p>
              <p className="mt-1 font-numeric text-2xl font-bold tabular-nums">
                {vm.dayStats ? `${vm.dayStats.avgSystolic}/${vm.dayStats.avgDiastolic}` : "--/--"}
              </p>
              <p className={CAPTION}>
                {vm.dayStats
                  ? `${vm.dayStats.minSystolic}–${vm.dayStats.maxSystolic} / ${vm.dayStats.minDiastolic}–${vm.dayStats.maxDiastolic} (${vm.dayStats.count})`
                  : "No readings"}
              </p>
            </Card>
          </div>

          {distTotal > 0 && (
            <SectionShell variant="card" title="30-day distribution" aside={`${distTotal} readings`}>
              <div className="flex h-4 w-full overflow-hidden rounded-full bg-muted">
                {vm.distribution30d
                  .filter((r) => r.count > 0)
                  .map((r) => (
                    <div key={r.category} style={{ width: `${r.pct}%` }} className={cn(BAR_TONE[r.tone])} title={`${r.label}: ${r.count} (${r.pct}%)`} />
                  ))}
              </div>
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                {vm.distribution30d
                  .filter((r) => r.count > 0)
                  .map((r) => (
                    <span key={r.category} className="inline-flex items-center gap-1.5">
                      <span className={cn("size-2 rounded-full", BAR_TONE[r.tone])} />
                      <span className="text-foreground-secondary">{r.label}</span>
                      <span className="font-numeric font-semibold tabular-nums">{r.pct}%</span>
                    </span>
                  ))}
              </div>
            </SectionShell>
          )}
        </div>
      }
      footer={<BloodPressureCard data={vm.summary} />}
    />
  )
}
