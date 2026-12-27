"use client"

import { useState, useTransition } from "react"
import { Activity, Droplets, HeartPulse, Plus, X } from "lucide-react"
import type { CkmOrganKey, CkmProfile, CkmStatus } from "@/core/algorithms/ckm"
import { logLabResultAction } from "@/server/actions/labs"
import { cn } from "@/lib/utils"
import { CAPTION } from "@/components/metrics/primitives"
import { SectionShell } from "@/components/shells/SectionShell"

const ORGAN_ICON: Record<CkmOrganKey, React.ReactNode> = {
  cardiovascular: <HeartPulse className="size-4" />,
  kidney: <Droplets className="size-4" />,
  metabolic: <Activity className="size-4" />,
}

const STATUS_STYLE: Record<CkmStatus, { pill: string; bar: string; label: string }> = {
  optimal: { pill: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30", bar: "bg-emerald-400", label: "Optimal" },
  borderline: { pill: "bg-amber-500/15 text-amber-400 border-amber-500/30", bar: "bg-amber-400", label: "Borderline" },
  impaired: { pill: "bg-rose-500/15 text-rose-400 border-rose-500/30", bar: "bg-rose-400", label: "Impaired" },
  no_data: { pill: "bg-muted text-muted-foreground border-border", bar: "bg-muted-foreground/30", label: "No data" },
}

const numOrUndef = (v: string) => {
  const t = v.trim()
  if (!t) return undefined
  const n = Number(t)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

export function CkmPanel({ ckm }: { ckm: CkmProfile }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const [form, setForm] = useState({
    day: "",
    totalChol: "",
    hdl: "",
    cholHdl: "",
    egfr: "",
    glucose: "",
    insulin: "",
    homaIr: "",
    notes: "",
  })

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    startTransition(async () => {
      const res = await logLabResultAction({
        day: form.day || undefined,
        totalCholMgDl: numOrUndef(form.totalChol),
        hdlMgDl: numOrUndef(form.hdl),
        cholHdlRatio: numOrUndef(form.cholHdl),
        egfr: numOrUndef(form.egfr),
        fastingGlucoseMgDl: numOrUndef(form.glucose),
        fastingInsulinUiuMl: numOrUndef(form.insulin),
        homaIr: numOrUndef(form.homaIr),
        notes: form.notes.trim() || undefined,
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      setOpen(false)
      setForm({ day: "", totalChol: "", hdl: "", cholHdl: "", egfr: "", glucose: "", insulin: "", homaIr: "", notes: "" })
    })
  }

  return (
    <SectionShell
      variant="card"
      title="CKM Organ Profile (Labs)"
      info={{
        title: "Cardiovascular-Kidney-Metabolic Health",
        body: "From Google Research (arXiv:2603.27787v4): integrates three routine blood biomarkers — Chol/HDL ratio (cardiovascular), eGFR (kidney), and HOMA-IR (metabolic) — to catch silent single-organ strain early.",
      }}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-semibold">{ckm.phenotype}</p>
            <p className={CAPTION}>
              {ckm.day ? `Latest lab panel: ${ckm.day}` : "Add routine blood tests to add CKM risk to Pulse Age."}
              {ckm.ckmDeltaYears != null && ckm.ckmDeltaYears !== 0 && ` · +${ckm.ckmDeltaYears.toFixed(1)} yr`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background/60 px-3 py-1.5 text-xs font-medium hover:bg-accent"
          >
            {open ? <X className="size-3.5" /> : <Plus className="size-3.5" />}
            {open ? "Close" : "Log labs"}
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {ckm.organs.map((o) => {
            const st = STATUS_STYLE[o.status]
            // Map deviance [-2, +1.5] onto 0..100% bar width
            const pct = o.deviance == null ? 0 : Math.min(100, Math.max(6, ((o.deviance + 2) / 3.5) * 100))
            return (
              <div key={o.organ} className="space-y-2 rounded-xl border border-border bg-background/30 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium capitalize text-muted-foreground">
                    {ORGAN_ICON[o.organ]} {o.organ}
                  </span>
                  <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", st.pill)}>{st.label}</span>
                </div>
                <div className="flex items-baseline justify-between gap-2 tabular-nums">
                  <span className="text-xl font-semibold">
                    {o.value == null ? "—" : o.biomarker === "egfr" ? Math.round(o.value) : o.value.toFixed(2)}
                  </span>
                  <span className={CAPTION}>Target {o.biomarker === "egfr" ? `>${o.threshold}` : `<${o.threshold}`}</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-border">
                  <div className={cn("h-full rounded-full transition-all", st.bar)} style={{ width: `${pct}%` }} />
                </div>
                <p className={CAPTION}>
                  {o.label}
                  {o.yearsDelta != null && o.yearsDelta > 0 ? ` · +${o.yearsDelta.toFixed(1)} yr` : ""}
                </p>
              </div>
            )
          })}
        </div>

        {open && (
          <form onSubmit={submit} className="space-y-3 rounded-xl border border-border bg-background/50 p-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Lab date</span>
                <input
                  type="date"
                  value={form.day}
                  onChange={(e) => setForm((f) => ({ ...f, day: e.target.value }))}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Total Chol (mg/dL)</span>
                <input
                  type="number"
                  step="any"
                  value={form.totalChol}
                  onChange={(e) => setForm((f) => ({ ...f, totalChol: e.target.value }))}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                  placeholder="180"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">HDL (mg/dL)</span>
                <input
                  type="number"
                  step="any"
                  value={form.hdl}
                  onChange={(e) => setForm((f) => ({ ...f, hdl: e.target.value }))}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                  placeholder="60"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Chol/HDL ratio (optional)</span>
                <input
                  type="number"
                  step="any"
                  value={form.cholHdl}
                  onChange={(e) => setForm((f) => ({ ...f, cholHdl: e.target.value }))}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                  placeholder="auto"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">eGFR (mL/min/1.73m²)</span>
                <input
                  type="number"
                  step="any"
                  value={form.egfr}
                  onChange={(e) => setForm((f) => ({ ...f, egfr: e.target.value }))}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                  placeholder="95"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">HOMA-IR (optional)</span>
                <input
                  type="number"
                  step="any"
                  value={form.homaIr}
                  onChange={(e) => setForm((f) => ({ ...f, homaIr: e.target.value }))}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                  placeholder="auto"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Fasting glucose (mg/dL)</span>
                <input
                  type="number"
                  step="any"
                  value={form.glucose}
                  onChange={(e) => setForm((f) => ({ ...f, glucose: e.target.value }))}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                  placeholder="88"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Fasting insulin (µIU/mL)</span>
                <input
                  type="number"
                  step="any"
                  value={form.insulin}
                  onChange={(e) => setForm((f) => ({ ...f, insulin: e.target.value }))}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                  placeholder="6"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Notes</span>
                <input
                  type="text"
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                  placeholder="Fasting panel"
                />
              </label>
            </div>
            {error && <p className="text-xs text-rose-400">{error}</p>}
            <button
              type="submit"
              disabled={pending}
              className="rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
            >
              {pending ? "Saving..." : "Save lab panel"}
            </button>
          </form>
        )}
      </div>
    </SectionShell>
  )
}
