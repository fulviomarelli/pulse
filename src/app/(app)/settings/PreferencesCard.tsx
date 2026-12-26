"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { saveProfileAction } from "@/server/actions/profile"
import { CAPTION } from "@/components/metrics/primitives"
import { SectionShell } from "@/components/shells/SectionShell"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

type Defaults = {
  birthDate: string
  sex: "male" | "female"
  maxHr: number | null
  heightCm: number | null
  timeZone: string
  timeFormat: "24" | "12"
  bpGuideline: "aha" | "esh"
  excludeTaggedDays: boolean
  customHrZones: number[] | null
}

export function PreferencesCard({ defaults }: { defaults: Defaults }) {
  const router = useRouter()
  const [bpGuideline, setBpGuideline] = React.useState<"aha" | "esh">(defaults.bpGuideline)
  const [excludeTaggedDays, setExcludeTaggedDays] = React.useState(defaults.excludeTaggedDays)
  const [zonesText, setZonesText] = React.useState(defaults.customHrZones?.join(", ") ?? "")
  const [saving, setSaving] = React.useState(false)

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    const fd = new FormData()
    fd.set("birthDate", defaults.birthDate)
    fd.set("sex", defaults.sex)
    fd.set("maxHr", defaults.maxHr != null ? String(defaults.maxHr) : "")
    fd.set("heightCm", defaults.heightCm != null ? String(defaults.heightCm) : "")
    fd.set("timeZone", defaults.timeZone)
    fd.set("timeFormat", defaults.timeFormat)
    fd.set("bpGuideline", bpGuideline)
    fd.set("excludeTaggedDays", excludeTaggedDays ? "true" : "false")
    fd.set("customHrZones", zonesText.trim())
    const res = await saveProfileAction(null, fd)
    setSaving(false)
    if (!res?.ok) return void toast.error(res?.fields?.customHrZones ?? res?.error ?? "Couldn’t save preferences")
    toast.success("Analytics preferences saved")
    router.refresh()
  }

  return (
    <SectionShell variant="card" level={2} id="analytics" title="Analytics & zones">
      <form onSubmit={(e) => void save(e)} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="pref-bp">Blood pressure guideline</Label>
          <select
            id="pref-bp"
            value={bpGuideline}
            onChange={(e) => setBpGuideline(e.target.value as "aha" | "esh")}
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="esh">ESH 2023 (Europe)</option>
            <option value="aha">AHA/ACC 2017 (US)</option>
          </select>
        </div>
        <label className="flex cursor-pointer items-start gap-3">
          <input type="checkbox" checked={excludeTaggedDays} onChange={(e) => setExcludeTaggedDays(e.target.checked)} className="mt-1 size-4" />
          <span className="space-y-0.5">
            <span className="block text-[15px] leading-5 font-medium">Exclude tagged days from baselines</span>
            <span className={CAPTION}>Nights after illness, alcohol or travel tags are still scored, but kept out of HRV/RHR/resp/temp baselines.</span>
          </span>
        </label>
        <div className="space-y-1.5">
          <Label htmlFor="pref-zones">Custom HR zone bounds (bpm, optional)</Label>
          <Input id="pref-zones" value={zonesText} onChange={(e) => setZonesText(e.target.value)} placeholder="115, 130, 145, 160, 175 (blank = auto HRR)" />
          <p className={CAPTION}>Five strictly increasing lower bounds for Zones 1–5. Leave blank for automatic Karvonen HRR zones.</p>
        </div>
        <Button type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save preferences"}
        </Button>
      </form>
    </SectionShell>
  )
}
