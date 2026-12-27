import { Rabbit, Turtle } from "lucide-react"
import { cn } from "@/lib/utils"
import { AGE_LABEL, formatValue, MISSING } from "@/lib/format"
import { getHealthspan } from "@/server/queries/health"
import type { HealthspanVM } from "@/server/queries/types"
import { TrendChart } from "@/components/charts/TrendChart"
import { InsightCard } from "@/components/metrics/InsightCard"
import { TickScale } from "@/components/metrics/TickScale"
import { AgeOrb } from "@/components/metrics/AgeOrb"
import { DetailShell } from "@/components/shells/DetailShell"
import { EmptyState } from "@/components/shells/EmptyState"
import { SectionShell } from "@/components/shells/SectionShell"
import { CkmPanel } from "./CkmPanel"
import { ContributorCard } from "./ContributorCard"
import { WhatIfSimulator } from "./WhatIfSimulator"
import { pageDay, type SearchParams } from "../../_lib/day"
import { CAPTION } from "@/components/metrics/primitives"

export const metadata = { title: "Healthspan" }

const INFO = {
  title: "About Healthspan",
  body: (
    <p>
      {AGE_LABEL} v2 uses Google Research&apos;s Coachable Health Age (arXiv:2611.08568v1) with empirically weighted core domains (Sleep, RHR,
      AZM, Steps), plus optional Blood Pressure (Bundy 2017 / Ettehad 2016 / Luo 2020), VO2 max (FRIEND/Mandsager 2018), Sleep regularity, Strength (flattened past
      40 min/week), Lean mass, and CKM blood biomarkers (arXiv:2603.27787v4). Pace of Aging compares your last 30 days with the 6-month window.
      Both are estimates for personal insight, not a medical assessment.
    </p>
  ),
}

/** The one glow in the app (spec §2.6, docs/design/orb.md): the Pulse Age orb. `compact`: the collapsed header's 108 px orb. */
function Orb({ vm, compact }: { vm: HealthspanVM; compact?: boolean }) {
  const r = vm.result.value
  if (compact)
    // Hangs 8 px below the stats' centre line, about 30 px past the band, as in [latest-healthspan-collapsed-2].
    return (
      <div className="translate-y-2">
        <AgeOrb compact age={r?.pulseAge ?? null} deltaYears={r?.deltaYears ?? null} reason={vm.result.reason} />
      </div>
    )
  return (
    <div className="flex flex-col items-center gap-3">
      <AgeOrb age={r?.pulseAge ?? null} deltaYears={r?.deltaYears ?? null} provisional={vm.result.provisional} reason={vm.result.reason} size={300} />
      <p className={cn(CAPTION, "text-center tabular-nums")}>
        {r ? `Your age: ${formatValue("decimal1", vm.age)}` : "Healthspan needs 20 days of data."}
      </p>
      {r && vm.result.provisional && <p className={cn(CAPTION, "text-center")}>Healthspan firms up after 20 days of data.</p>}
    </div>
  )
}

/** Healthspan `/health/healthspan?d=` (spec §7.7): the ISO week containing `d`. */
export default async function HealthspanPage({ searchParams }: PageProps<"/health/healthspan">) {
  const { d, ctx } = await pageDay(searchParams as SearchParams, "/health/healthspan")
  const vm = await getHealthspan(d, ctx)
  const r = vm.result.value
  const pace = r ? { value: r.pace, reason: null, provisional: r.paceProvisional } : { value: null, reason: vm.result.reason, provisional: false }
  const hasHistory = vm.history.some((p) => p.value !== null)
  const group = (g: "sleep" | "strain" | "fitness") => vm.contributors.filter((c) => c.group === g)
  const n = vm.nextUpdateInDays
  // Collapsed header stats ([latest-healthspan-collapsed-1..5]): years younger in green, older in amber; pace in white.
  const older = !!r && r.deltaYears > 0
  const stats = {
    left: {
      value: r ? formatValue("decimal1", Math.abs(r.deltaYears)) : MISSING,
      label: older ? "Years older" : "Years younger",
      tone: r ? (older ? "warning" : "optimal") : undefined,
    },
    right: { value: r ? `${formatValue("decimal1", r.pace)}x` : MISSING, label: "Pace of aging" },
  } as const

  return (
    <DetailShell
      title="Healthspan"
      subtitle={n > 0 ? `Next update in ${n} ${n === 1 ? "day" : "days"}` : undefined}
      dateSwitcher={{ mode: "week" }}
      info={INFO}
      ground="healthspan"
      hero={<Orb vm={vm} />}
      stats={stats}
      collapse
      summary={
        <SectionShell variant="card" title="Pace of Aging">
          <TickScale
            variant="marker"
            label="Pace of Aging"
            metric={pace}
            min={-1}
            max={3}
            format="decimal1"
            unit="x"
            describe={r ? (r.pace < 1 ? "aging slower than your 6-month average" : r.pace > 1 ? "aging faster than your 6-month average" : "aging at the normal rate") : undefined}
            ends={["−1.0x", "1.0x", "3.0x"]}
            leading={
              <>
                <Turtle aria-hidden strokeWidth={1.75} /> Slow
              </>
            }
            trailing={
              <>
                Fast <Rabbit aria-hidden strokeWidth={1.75} />
              </>
            }
          />
          <p className={cn(CAPTION, "mt-3")}>
            {r?.paceProvisional
              ? "Pace of Aging uses a 6-month window. It firms up as history builds."
              : "Compares your last 30 days with your 6-month Pulse Age."}
          </p>
        </SectionShell>
      }
      insight={vm.insight && <InsightCard title={vm.insight.title} body={vm.insight.body} />}
      primary={
        <SectionShell variant="card" title={`${AGE_LABEL} history`}>
          {hasHistory ? (
            <TrendChart
              label={AGE_LABEL}
              data={{ value: vm.history.map((p) => ({ date: p.day, value: p.value, ref: p.age ?? null })), reason: null, provisional: false }}
              format="decimal1"
              colorBy="single"
              fixedRange="6m"
              reference={{ label: "Your age" }}
            />
          ) : (
            <EmptyState body="History builds one week at a time." />
          )}
        </SectionShell>
      }
      secondary={[
        <ContributorCard key="sleep" title="Sleep" items={group("sleep")} />,
        // Strain (3 inputs) and Fitness (4 inputs) beside Sleep; What-If and CKM span below cleanly.
        <ContributorCard key="fitness" title="Fitness" items={group("fitness")} className="xl:row-span-2" />,
        <ContributorCard key="strain" title="Strain" items={group("strain")} />,
        ...(vm.whatIf ? [<div key="whatif" className="xl:col-span-2"><WhatIfSimulator sim={vm.whatIf} /></div>] : []),
        ...(vm.ckm ? [<div key="ckm" className="xl:col-span-2"><CkmPanel ckm={vm.ckm} /></div>] : []),
      ]}
    />
  )
}
