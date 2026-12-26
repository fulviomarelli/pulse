"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ChartLine, HeartPulse, Plus, Trash2, Upload } from "lucide-react"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import { DAY, formatDay } from "@/lib/format"
import { addBloodPressure, deleteBloodPressure, importBloodPressureCsv } from "@/server/actions/bloodPressure"
import type { BloodPressureSummaryVM } from "@/server/queries/bloodPressure"
import { CAPTION, LABEL, StatusChip, ValueUnit } from "@/components/metrics/primitives"
import { ResponsiveSheet } from "@/components/shells/ResponsiveSheet"
import { Button } from "@/components/ui/button"
import { CARD_MATERIAL } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

type ColKey = "date" | "time" | "systolic" | "diastolic" | "pulse" | "position" | "arm" | "notes"

function detectDelimiter(text: string): string {
  const line = text.split(/\r?\n/, 1)[0] ?? ""
  const counts = [",", ";", "\t"].map((d) => [d, line.split(d).length - 1] as const)
  counts.sort((a, b) => b[1] - a[1])
  return counts[0][1] > 0 ? counts[0][0] : ","
}

function splitLine(line: string, sep: string): string[] {
  const out: string[] = []
  let cell = ""
  let q = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (q) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cell += '"'; i++ } else q = false
      } else cell += ch
    } else if (ch === '"') q = true
    else if (ch === sep) { out.push(cell.trim()); cell = "" }
    else cell += ch
  }
  out.push(cell.trim())
  return out
}

function guessMapping(headers: string[]): Record<ColKey, string> {
  const norm = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""))
  const pick = (...re: RegExp[]) => {
    const i = norm.findIndex((h) => re.some((r) => r.test(h)))
    return i >= 0 ? String(i) : ""
  }
  return {
    date: pick(/datetime/, /^data/, /^date/, /timestamp/, /giorno/),
    time: pick(/^ora/, /^time/, /hour/),
    systolic: pick(/systol/, /sistol/, /^sys$/, /^max/, /massim/),
    diastolic: pick(/diastol/, /^dia$/, /^min/, /minim/),
    pulse: pick(/pulse/, /polso/, /bpm/, /heartrate/, /^hr$/, /battit/, /freq/),
    position: pick(/posit/, /posiz/, /postur/),
    arm: pick(/^arm/, /bracc/, /^side/, /lato/),
    notes: pick(/^note/, /comment/, /memo/),
  }
}

export function BloodPressureCard({ data }: { data: BloodPressureSummaryVM }) {
  const router = useRouter()
  const [addOpen, setAddOpen] = React.useState(false)
  const [csvOpen, setCsvOpen] = React.useState(false)
  const [saving, setSaving] = React.useState(false)

  // Manual form
  const [sys, setSys] = React.useState("")
  const [dia, setDia] = React.useState("")
  const [pulse, setPulse] = React.useState("")
  const [at, setAt] = React.useState("")
  const [arm, setArm] = React.useState("")
  const [position, setPosition] = React.useState("")
  const [notes, setNotes] = React.useState("")

  // CSV state
  const [csvText, setCsvText] = React.useState("")
  const [csvSep, setCsvSep] = React.useState(",")
  const [csvHeaders, setCsvHeaders] = React.useState<string[]>([])
  const [csvPreview, setCsvPreview] = React.useState<string[][]>([])
  const [mapping, setMapping] = React.useState<Record<ColKey, string>>({
    date: "", time: "", systolic: "", diastolic: "", pulse: "", position: "", arm: "", notes: "",
  })

  const submitManual = async (e: React.FormEvent) => {
    e.preventDefault()
    const systolic = Number(sys)
    const diastolic = Number(dia)
    if (!Number.isFinite(systolic) || !Number.isFinite(diastolic)) return
    setSaving(true)
    const res = await addBloodPressure({
      systolic,
      diastolic,
      pulseBpm: pulse ? Number(pulse) : null,
      at: at || undefined,
      arm: arm || null,
      position: position || null,
      notes: notes || null,
    })
    setSaving(false)
    if (!res.ok) return void toast.error(res.error)
    toast.success(res.data.duplicate ? "Already recorded" : "Blood pressure saved")
    setSys(""); setDia(""); setPulse(""); setAt(""); setNotes("")
    setAddOpen(false)
    router.refresh()
  }

  const onFile = async (file: File | undefined) => {
    if (!file) return
    const text = (await file.text()).replace(/^\uFEFF/, "")
    const sep = detectDelimiter(text)
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0)
    if (lines.length < 2) return void toast.error("CSV needs a header row and at least one reading.")
    const headers = splitLine(lines[0], sep)
    setCsvText(text)
    setCsvSep(sep)
    setCsvHeaders(headers)
    setCsvPreview(lines.slice(1, 6).map((l) => splitLine(l, sep)))
    setMapping(guessMapping(headers))
  }

  const submitCsv = async () => {
    if (mapping.date === "" || mapping.systolic === "" || mapping.diastolic === "") {
      return void toast.error("Select Date, Systolic and Diastolic columns.")
    }
    setSaving(true)
    const opt = (k: ColKey) => (mapping[k] === "" ? null : Number(mapping[k]))
    const res = await importBloodPressureCsv({
      csv: csvText,
      delimiter: csvSep,
      mapping: {
        date: Number(mapping.date),
        time: opt("time"),
        systolic: Number(mapping.systolic),
        diastolic: Number(mapping.diastolic),
        pulse: opt("pulse"),
        position: opt("position"),
        arm: opt("arm"),
        notes: opt("notes"),
      },
    })
    setSaving(false)
    if (!res.ok) return void toast.error(res.error)
    toast.success(`Imported ${res.data.inserted} readings (${res.data.duplicates} duplicates skipped, ${res.data.invalid} invalid)`)
    setCsvOpen(false)
    setCsvText(""); setCsvHeaders([]); setCsvPreview([])
    router.refresh()
  }

  const remove = async (id: number) => {
    const res = await deleteBloodPressure({ id })
    if (!res.ok) return void toast.error(res.error)
    toast.success("Reading deleted")
    router.refresh()
  }

  const { latest, avg7d, avg30d, dayReadings } = data

  return (
    <div className="space-y-3">
      <div className={cn(CARD_MATERIAL, "space-y-4 p-4")}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <HeartPulse aria-hidden className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
            <span className={cn(LABEL, "text-foreground-secondary")}>Blood pressure</span>
          </div>
          <div className="flex shrink-0 gap-1.5">
            <Button asChild size="sm" variant="ghost">
              <Link href="/metric/blood_pressure">
                <ChartLine aria-hidden className="size-3.5" /> Chart
              </Link>
            </Button>
            <Button size="sm" variant="outline" onClick={() => setCsvOpen(true)}>
              <Upload aria-hidden className="size-3.5" /> CSV
            </Button>
            <Button size="sm" variant="default" onClick={() => setAddOpen(true)}>
              <Plus aria-hidden className="size-3.5" /> Log
            </Button>
          </div>
        </div>

        {latest ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="space-y-1.5">
                <ValueUnit
                  value={`${latest.systolic}/${latest.diastolic}`}
                  unit="mmHg"
                  className="font-numeric text-[30px] leading-9 font-bold tracking-[-0.01em]"
                  unitClassName="text-sm leading-5 font-medium text-foreground-secondary"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <StatusChip tone={latest.category.tone}>{latest.category.label}</StatusChip>
                  {latest.pulseBpm != null && <span className={cn(CAPTION, "tabular-nums")}>{latest.pulseBpm} bpm</span>}
                </div>
              </div>
              <div className="text-right">
                <p className={cn(CAPTION, "tabular-nums")}>{formatDay(latest.day, DAY.short)}, {latest.time}</p>
                {(latest.arm || latest.position) && (
                  <p className={CAPTION}>{[latest.arm, latest.position].filter(Boolean).join(" · ")}</p>
                )}
              </div>
            </div>

            {(avg7d || avg30d) && (
              <div className="grid grid-cols-2 gap-3 border-t border-border pt-3">
                <div>
                  <p className={CAPTION}>7-day average</p>
                  <p className="font-numeric text-base font-bold tabular-nums">
                    {avg7d ? `${avg7d.systolic}/${avg7d.diastolic} mmHg` : "--"}
                  </p>
                  {avg7d && <p className={CAPTION}>{avg7d.count} readings</p>}
                </div>
                <div>
                  <p className={CAPTION}>30-day average</p>
                  <p className="font-numeric text-base font-bold tabular-nums">
                    {avg30d ? `${avg30d.systolic}/${avg30d.diastolic} mmHg` : "--"}
                  </p>
                  {avg30d && <p className={CAPTION}>{avg30d.count} readings</p>}
                </div>
              </div>
            )}

            {dayReadings.length > 0 && (
              <div className="border-t border-border pt-3">
                <p className={cn(CAPTION, "mb-2")}>Readings on this day ({dayReadings.length})</p>
                <ul className="divide-y divide-border">
                  {dayReadings.map((r) => (
                    <li key={r.id} className="flex min-h-11 items-center gap-3 py-1.5">
                      <span className="min-w-0 flex-1">
                        <span className="font-numeric text-[15px] font-semibold tabular-nums">
                          {r.systolic}/{r.diastolic} mmHg
                          {r.pulseBpm != null && <span className="ml-2 text-[13px] font-normal text-foreground-secondary">{r.pulseBpm} bpm</span>}
                        </span>
                        <span className={cn(CAPTION, "block truncate tabular-nums")}>
                          {r.time} · {r.source}
                          {r.arm ? ` · ${r.arm}` : ""}
                          {r.position ? ` · ${r.position}` : ""}
                        </span>
                      </span>
                      <StatusChip tone={r.category.tone}>{r.category.label}</StatusChip>
                      <Button variant="ghost" size="icon-sm" aria-label="Delete reading" onClick={() => void remove(r.id)}>
                        <Trash2 aria-hidden className="size-3.5 text-muted-foreground" />
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : (
          <p className={cn(CAPTION, "text-pretty")}>
            No blood pressure readings yet. Log one manually, import a CSV file, or sync automatically from Android Health Connect.
          </p>
        )}
      </div>

      <p className={cn(CAPTION, "px-1 text-pretty")}>
        Not a medical diagnosis. Categories are informational AHA/ESC ranges; share elevated or concerning readings with your doctor.
      </p>

      <ResponsiveSheet open={addOpen} onOpenChange={setAddOpen} title="Log blood pressure">
        <form onSubmit={(e) => void submitManual(e)} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="bp-sys">Systolic (mmHg)</Label>
              <Input id="bp-sys" type="number" min={40} max={300} required value={sys} onChange={(e) => setSys(e.target.value)} placeholder="120" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bp-dia">Diastolic (mmHg)</Label>
              <Input id="bp-dia" type="number" min={20} max={200} required value={dia} onChange={(e) => setDia(e.target.value)} placeholder="80" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="bp-pulse">Pulse (bpm, optional)</Label>
              <Input id="bp-pulse" type="number" min={20} max={250} value={pulse} onChange={(e) => setPulse(e.target.value)} placeholder="65" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bp-at">Date &amp; time (optional)</Label>
              <Input id="bp-at" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="bp-arm">Arm (optional)</Label>
              <Input id="bp-arm" value={arm} onChange={(e) => setArm(e.target.value)} placeholder="Left / Right" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bp-pos">Position (optional)</Label>
              <Input id="bp-pos" value={position} onChange={(e) => setPosition(e.target.value)} placeholder="Sitting" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bp-notes">Notes (optional)</Label>
            <Input id="bp-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Morning, rested" />
          </div>
          <Button type="submit" size="touch" className="w-full" disabled={saving}>
            {saving ? "Saving…" : "Save reading"}
          </Button>
        </form>
      </ResponsiveSheet>

      <ResponsiveSheet open={csvOpen} onOpenChange={setCsvOpen} title="Import blood pressure CSV">
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="bp-csv-file">CSV file</Label>
            <Input id="bp-csv-file" type="file" accept=".csv,text/csv,text/plain" onChange={(e) => void onFile(e.target.files?.[0])} />
            <p className={CAPTION}>Multiple readings on the same day are preserved; exact duplicates (same time, systolic and diastolic) are skipped.</p>
          </div>
          {csvHeaders.length > 0 && (
            <>
              <div className="grid grid-cols-2 gap-3">
                {([
                  ["date", "Date *"],
                  ["time", "Time"],
                  ["systolic", "Systolic *"],
                  ["diastolic", "Diastolic *"],
                  ["pulse", "Pulse"],
                  ["arm", "Arm"],
                  ["position", "Position"],
                  ["notes", "Notes"],
                ] as const).map(([key, label]) => (
                  <div key={key} className="space-y-1">
                    <Label htmlFor={`map-${key}`}>{label}</Label>
                    <select
                      id={`map-${key}`}
                      className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                      value={mapping[key]}
                      onChange={(e) => setMapping((prev) => ({ ...prev, [key]: e.target.value }))}
                    >
                      <option value="">—</option>
                      {csvHeaders.map((h, i) => (
                        <option key={`${h}-${i}`} value={String(i)}>{h || `Column ${i + 1}`}</option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted">
                    <tr>
                      {csvHeaders.map((h, i) => (
                        <th key={i} className="px-2 py-1.5 font-medium whitespace-nowrap">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {csvPreview.map((r, ri) => (
                      <tr key={ri}>
                        {csvHeaders.map((_, ci) => (
                          <td key={ci} className="px-2 py-1 whitespace-nowrap tabular-nums">{r[ci] ?? ""}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Button size="touch" className="w-full" onClick={() => void submitCsv()} disabled={saving}>
                {saving ? "Importing…" : "Import readings"}
              </Button>
            </>
          )}
        </div>
      </ResponsiveSheet>
    </div>
  )
}
