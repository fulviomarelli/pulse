"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { ArrowDown, ArrowUp, Eye, EyeOff, SlidersHorizontal } from "lucide-react"
import { toast } from "sonner"
import { HOME_MODULE_META, type HomeLayout, type HomeModule } from "@/lib/homeLayout"
import { saveHomeLayoutAction } from "@/server/actions/homeLayout"
import { ResponsiveSheet } from "@/components/shells/ResponsiveSheet"
import { Button } from "@/components/ui/button"

export function EditHome({ initial }: { initial: HomeLayout }) {
  const router = useRouter()
  const [open, setOpen] = React.useState(false)
  const [order, setOrder] = React.useState<HomeModule[]>(initial.order)
  const [hidden, setHidden] = React.useState<Set<HomeModule>>(() => new Set(initial.hidden))
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    setOrder(initial.order)
    setHidden(new Set(initial.hidden))
  }, [initial])

  const move = (idx: number, dir: -1 | 1) => {
    const target = idx + dir
    if (target < 0 || target >= order.length) return
    const next = [...order]
    ;[next[idx], next[target]] = [next[target], next[idx]]
    setOrder(next)
  }

  const toggle = (mod: HomeModule) => {
    setHidden((prev) => {
      const next = new Set(prev)
      if (next.has(mod)) next.delete(mod)
      else next.add(mod)
      return next
    })
  }

  const save = async () => {
    setSaving(true)
    const res = await saveHomeLayoutAction({ order, hidden: [...hidden] })
    setSaving(false)
    if (!res.ok) return void toast.error(res.error)
    toast.success("Home layout saved")
    setOpen(false)
    router.refresh()
  }

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)} className="gap-1.5 text-xs text-muted-foreground hover:text-foreground">
        <SlidersHorizontal aria-hidden className="size-3.5" /> Edit home
      </Button>
      <ResponsiveSheet
        open={open}
        onOpenChange={setOpen}
        title="Edit Home"
        description="Choose which sections appear on Home and in what order. Synced across devices."
      >
        <div className="space-y-4 pb-4">
          <ul className="divide-y divide-border rounded-xl border border-border">
            {order.map((mod, idx) => {
              const isHidden = hidden.has(mod)
              const meta = HOME_MODULE_META[mod]
              return (
                <li key={mod} className="flex items-center gap-2 px-3 py-2.5">
                  <button
                    type="button"
                    aria-label={isHidden ? `Show ${meta.label}` : `Hide ${meta.label}`}
                    onClick={() => toggle(mod)}
                    className="grid size-8 shrink-0 place-items-center rounded-lg bg-foreground/[0.05] text-foreground-secondary hover:bg-foreground/[0.1]"
                  >
                    {isHidden ? <EyeOff className="size-4 opacity-50" /> : <Eye className="size-4" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className={isHidden ? "truncate text-sm font-medium text-muted-foreground line-through" : "truncate text-sm font-medium"}>{meta.label}</p>
                    <p className="truncate text-[11px] text-muted-foreground">{meta.description}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button size="icon-sm" variant="ghost" disabled={idx === 0} aria-label={`Move ${meta.label} up`} onClick={() => move(idx, -1)}>
                      <ArrowUp className="size-3.5" />
                    </Button>
                    <Button size="icon-sm" variant="ghost" disabled={idx === order.length - 1} aria-label={`Move ${meta.label} down`} onClick={() => move(idx, 1)}>
                      <ArrowDown className="size-3.5" />
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save layout"}
            </Button>
          </div>
        </div>
      </ResponsiveSheet>
    </>
  )
}
