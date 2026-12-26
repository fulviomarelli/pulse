import { connection } from "next/server"
import { DAY, formatDay } from "@/lib/format"
import { userCtx } from "@/server/queries/common"
import { getNutrition } from "@/server/queries/nutrition"
import { CAPTION, StatusChip } from "@/components/metrics/primitives"
import { DetailShell } from "@/components/shells/DetailShell"
import { SectionShell } from "@/components/shells/SectionShell"
import { RecentFoodRow, SameAsYesterdayButton } from "./NutritionActions"

export const metadata = { title: "Nutrition & Calorie Balance" }

export default async function NutritionPage() {
  await connection()
  const vm = await getNutrition(await userCtx())
  const deltaToday = vm.burnedToday != null ? vm.macros.kcal - vm.burnedToday : null

  return (
    <DetailShell
      title="Nutrition"
      subtitle="Calorie balance & quick food log"
      backHref="/more"
      action={<SameAsYesterdayButton count={vm.yesterdayFoodCount} />}
      hero={
        <div className="grid w-full grid-cols-2 gap-4 py-2 sm:grid-cols-4">
          <div>
            <p className={CAPTION}>Eaten</p>
            <p className="font-numeric text-2xl font-bold tabular-nums">{vm.macros.kcal} kcal</p>
          </div>
          <div>
            <p className={CAPTION}>Burned</p>
            <p className="font-numeric text-2xl font-bold tabular-nums">{vm.burnedToday != null ? `${vm.burnedToday} kcal` : "--"}</p>
          </div>
          <div>
            <p className={CAPTION}>Balance</p>
            <p className="font-numeric text-2xl font-bold tabular-nums">
              {deltaToday != null ? `${deltaToday > 0 ? "+" : ""}${deltaToday} kcal` : "--"}
            </p>
          </div>
          <div>
            <p className={CAPTION}>Macros (P/C/F)</p>
            <p className="font-numeric text-lg font-bold tabular-nums">
              {vm.macros.protein}/{vm.macros.carbs}/{vm.macros.fat} g
            </p>
          </div>
        </div>
      }
      primary={
        <SectionShell variant="card" title="14-day calorie balance">
          <ul className="divide-y divide-border">
            {[...vm.balanceDays].reverse().map((d) => (
              <li key={d.day} className="flex min-h-11 items-center justify-between gap-3 py-1.5 text-sm">
                <span className="font-medium">{formatDay(d.day, DAY.short)}</span>
                <span className="font-numeric text-foreground-secondary tabular-nums">
                  {d.eaten != null ? `${d.eaten}` : "--"} / {d.burned != null ? `${d.burned}` : "--"} kcal
                </span>
                {d.delta != null ? (
                  <StatusChip tone={Math.abs(d.delta) <= 250 ? "optimal" : d.delta > 250 ? "warning" : "neutral"}>
                    {d.delta > 0 ? `+${d.delta}` : d.delta}
                  </StatusChip>
                ) : (
                  <span className={CAPTION}>--</span>
                )}
              </li>
            ))}
          </ul>
        </SectionShell>
      }
      footer={
        <SectionShell variant="card" title="Recent foods (1-tap log)">
          {vm.recentFoods.length ? (
            <ul className="divide-y divide-border">
              {vm.recentFoods.map((f) => (
                <RecentFoodRow key={f.key} food={f} />
              ))}
            </ul>
          ) : (
            <p className={CAPTION}>No named foods logged in the last 30 days yet.</p>
          )}
        </SectionShell>
      }
    />
  )
}
