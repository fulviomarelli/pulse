"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Copy, Plus } from "lucide-react"
import { toast } from "sonner"
import { logEntry } from "@/server/actions/log"
import { copyYesterdayMeals } from "@/server/actions/nutrition"
import type { RecentFood } from "@/server/queries/nutrition"
import { CAPTION } from "@/components/metrics/primitives"
import { Button } from "@/components/ui/button"

export function SameAsYesterdayButton({ count }: { count: number }) {
  const router = useRouter()
  const [busy, setBusy] = React.useState(false)
  const run = async () => {
    setBusy(true)
    const res = await copyYesterdayMeals()
    setBusy(false)
    if (!res.ok) return void toast.error(res.error)
    toast.success(`Copied ${res.data.copied} meals from yesterday`)
    router.refresh()
  }
  return (
    <Button size="sm" variant="outline" disabled={busy || count === 0} onClick={() => void run()}>
      <Copy aria-hidden className="size-3.5" /> Same as yesterday ({count})
    </Button>
  )
}

export function RecentFoodRow({ food }: { food: RecentFood }) {
  const router = useRouter()
  const [busy, setBusy] = React.useState(false)
  const add = async () => {
    setBusy(true)
    const res = await logEntry({
      kind: "food",
      name: food.name,
      meal: food.meal,
      kcal: food.kcal,
      protein: food.protein ?? null,
      carbs: food.carbs ?? null,
      fat: food.fat ?? null,
    })
    setBusy(false)
    if (!res.ok) return void toast.error(res.error)
    toast.success(`Logged ${food.name}`)
    router.refresh()
  }
  return (
    <li className="flex min-h-13 items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-medium">{food.name}</p>
        <p className={CAPTION}>
          {food.kcal} kcal
          {food.protein != null ? ` · P ${food.protein}g` : ""}
          {food.carbs != null ? ` · C ${food.carbs}g` : ""}
          {food.fat != null ? ` · F ${food.fat}g` : ""} · {food.count}×
        </p>
      </div>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void add()}>
        <Plus aria-hidden className="size-3.5" /> Log
      </Button>
    </li>
  )
}
