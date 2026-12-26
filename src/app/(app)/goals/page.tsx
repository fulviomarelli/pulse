import { connection } from "next/server"
import { rangeLabel } from "@/lib/format"
import { userCtx } from "@/server/queries/common"
import { getGoals } from "@/server/queries/goals"
import { CAPTION } from "@/components/metrics/primitives"
import { DetailShell } from "@/components/shells/DetailShell"
import { SectionShell } from "@/components/shells/SectionShell"
import { Card } from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import { GoalsForm } from "./GoalsForm"

export const metadata = { title: "Weekly Plan & Goals" }

export default async function GoalsPage() {
  await connection()
  const vm = await getGoals(await userCtx())
  return (
    <DetailShell
      title="Weekly Plan"
      subtitle={rangeLabel(vm.weekStart, vm.weekEnd)}
      backHref="/calendar"
      hero={
        <div className="py-2 text-center">
          <p className="font-numeric text-[56px] leading-none font-bold tabular-nums">{vm.overallPct}%</p>
          <p className="mt-2 text-xs font-bold tracking-[0.1em] text-foreground-secondary uppercase">Weekly completion</p>
        </div>
      }
      primary={
        <SectionShell variant="card" title="Progress this week">
          <div className="space-y-4">
            {vm.progress.map((p) => (
              <div key={p.key} className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[15px] font-medium">{p.label}</span>
                  <span className="font-numeric text-sm text-foreground-secondary tabular-nums">
                    {p.done} / {p.target} {p.unit} ({p.pct}%)
                  </span>
                </div>
                <Progress value={p.pct} aria-label={p.label} className="h-2 bg-muted" />
              </div>
            ))}
          </div>
        </SectionShell>
      }
      footer={
        <SectionShell variant="card" title="Edit targets">
          <Card className="border-0 bg-transparent p-0 shadow-none ring-0">
            <GoalsForm initial={vm.targets} />
            <p className={`${CAPTION} mt-3`}>Progress tracks Monday to Sunday in your local time zone.</p>
          </Card>
        </SectionShell>
      }
    />
  )
}
