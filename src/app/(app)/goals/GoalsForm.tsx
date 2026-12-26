"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { saveWeeklyGoals } from "@/server/actions/goals"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

type Targets = {
  sleepHoursTarget: number
  strainTarget: number
  zone13MinTarget: number
  zone45MinTarget: number
  strengthMinTarget: number
  stepsDailyTarget: number
  caloriesDailyTarget: number | null
}

export function GoalsForm({ initial }: { initial: Targets }) {
  const router = useRouter()
  const [saving, setSaving] = React.useState(false)
  const [f, setF] = React.useState({
    sleepHoursTarget: String(initial.sleepHoursTarget),
    strainTarget: String(initial.strainTarget),
    zone13MinTarget: String(initial.zone13MinTarget),
    zone45MinTarget: String(initial.zone45MinTarget),
    strengthMinTarget: String(initial.strengthMinTarget),
    stepsDailyTarget: String(initial.stepsDailyTarget),
    caloriesDailyTarget: initial.caloriesDailyTarget != null ? String(initial.caloriesDailyTarget) : "",
  })

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    const res = await saveWeeklyGoals({
      sleepHoursTarget: Number(f.sleepHoursTarget),
      strainTarget: Number(f.strainTarget),
      zone13MinTarget: Number(f.zone13MinTarget),
      zone45MinTarget: Number(f.zone45MinTarget),
      strengthMinTarget: Number(f.strengthMinTarget),
      stepsDailyTarget: Number(f.stepsDailyTarget),
      caloriesDailyTarget: f.caloriesDailyTarget.trim() ? Number(f.caloriesDailyTarget) : null,
    })
    setSaving(false)
    if (!res.ok) return void toast.error(res.error)
    toast.success("Weekly goals saved")
    router.refresh()
  }

  const field = (key: keyof typeof f, label: string, step = "1") => (
    <div className="space-y-1.5">
      <Label htmlFor={`goal-${key}`}>{label}</Label>
      <Input id={`goal-${key}`} type="number" step={step} value={f[key]} onChange={(e) => setF((p) => ({ ...p, [key]: e.target.value }))} />
    </div>
  )

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {field("zone13MinTarget", "HR Zones 1–3 (min / week)")}
        {field("zone45MinTarget", "HR Zones 4–5 (min / week)")}
        {field("strengthMinTarget", "Strength (min / week)")}
        {field("stepsDailyTarget", "Steps (per day)")}
        {field("sleepHoursTarget", "Sleep (hours / night)", "0.5")}
        {field("strainTarget", "Daily strain target", "0.5")}
        {field("caloriesDailyTarget", "Calories eaten (kcal / day, opt)")}
      </div>
      <Button type="submit" size="touch" disabled={saving} className="w-full sm:w-auto">
        {saving ? "Saving…" : "Save goals"}
      </Button>
    </form>
  )
}
