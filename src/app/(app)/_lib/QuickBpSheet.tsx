"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { addBloodPressure } from "@/server/actions/bloodPressure"
import { ResponsiveSheet } from "@/components/shells/ResponsiveSheet"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

export function QuickBpSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter()
  const [sys, setSys] = React.useState("")
  const [dia, setDia] = React.useState("")
  const [pulse, setPulse] = React.useState("")
  const [notes, setNotes] = React.useState("")
  const [saving, setSaving] = React.useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const systolic = Number(sys)
    const diastolic = Number(dia)
    if (!Number.isFinite(systolic) || !Number.isFinite(diastolic)) return
    setSaving(true)
    const res = await addBloodPressure({
      systolic,
      diastolic,
      pulseBpm: pulse ? Number(pulse) : null,
      notes: notes.trim() || null,
    })
    setSaving(false)
    if (!res.ok) return void toast.error(res.error)
    toast.success(res.data.duplicate ? "Already recorded" : "Blood pressure saved")
    setSys("")
    setDia("")
    setPulse("")
    setNotes("")
    onOpenChange(false)
    router.refresh()
  }

  return (
    <ResponsiveSheet open={open} onOpenChange={onOpenChange} title="Log blood pressure" description="Add a systolic/diastolic reading (mmHg).">
      <form onSubmit={(e) => void submit(e)} className="space-y-4 pb-4">
        <div className="grid grid-cols-3 gap-2">
          <div className="space-y-1">
            <Label htmlFor="qbp-sys">Systolic</Label>
            <Input id="qbp-sys" type="number" inputMode="numeric" min={40} max={300} required placeholder="120" value={sys} onChange={(e) => setSys(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="qbp-dia">Diastolic</Label>
            <Input id="qbp-dia" type="number" inputMode="numeric" min={20} max={200} required placeholder="80" value={dia} onChange={(e) => setDia(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="qbp-pul">Pulse</Label>
            <Input id="qbp-pul" type="number" inputMode="numeric" min={20} max={250} placeholder="65" value={pulse} onChange={(e) => setPulse(e.target.value)} />
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="qbp-notes">Notes (optional)</Label>
          <Input id="qbp-notes" placeholder="Morning, seated, left arm" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
    </ResponsiveSheet>
  )
}
