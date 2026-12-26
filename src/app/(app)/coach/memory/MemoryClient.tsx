"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { clearAllCoachMemories, deleteCoachMemory, saveCoachMemory } from "@/server/actions/coachMemory"
import { MEMORY_CATEGORIES, type MemoryCategory } from "@/server/coach/memory"
import { CAPTION, StatusChip } from "@/components/metrics/primitives"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

export type MemoryItem = {
  id: string
  text: string
  category: MemoryCategory
  status: "active" | "superseded"
  sourceDay: string
  expiresDay: string | null
}

export function MemoryClient({ memories }: { memories: MemoryItem[] }) {
  const router = useRouter()
  const [text, setText] = React.useState("")
  const [category, setCategory] = React.useState<MemoryCategory>("condition")
  const [expiresDay, setExpiresDay] = React.useState("")
  const [busy, setBusy] = React.useState(false)

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    setBusy(true)
    const res = await saveCoachMemory({ text: text.trim(), category, expiresDay: expiresDay || null })
    setBusy(false)
    if (!res.ok) return void toast.error(res.error)
    setText(""); setExpiresDay("")
    toast.success("Memory saved")
    router.refresh()
  }

  const remove = async (id: string) => {
    const res = await deleteCoachMemory(id)
    if (!res.ok) return void toast.error(res.error)
    toast.success("Deleted (superseded fact restored if any)")
    router.refresh()
  }

  const clear = async () => {
    const res = await clearAllCoachMemories()
    if (!res.ok) return void toast.error(res.error)
    toast.success("All memories cleared")
    router.refresh()
  }

  const active = memories.filter((m) => m.status === "active")
  const superseded = memories.filter((m) => m.status === "superseded")

  return (
    <div className="space-y-6">
      <form onSubmit={(e) => void add(e)} className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="mem-text">Fact to remember</Label>
          <Input id="mem-text" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Recovering from left knee tendonitis" required />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="mem-cat">Category</Label>
            <select
              id="mem-cat"
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              value={category}
              onChange={(e) => setCategory(e.target.value as MemoryCategory)}
            >
              {MEMORY_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mem-exp">Expires on (optional)</Label>
            <Input id="mem-exp" type="date" value={expiresDay} onChange={(e) => setExpiresDay(e.target.value)} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            <Plus aria-hidden className="size-4" /> Save memory
          </Button>
          {memories.length > 0 && (
            <Button type="button" variant="outline" onClick={() => void clear()}>
              Clear all
            </Button>
          )}
        </div>
      </form>

      <ul className="divide-y divide-border border-t border-border">
        {active.length ? (
          active.map((m) => (
            <li key={m.id} className="flex min-h-13 items-start gap-3 py-3">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-[15px] leading-5">{m.text}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusChip tone="neutral">{m.category}</StatusChip>
                  <span className={CAPTION}>saved {m.sourceDay}{m.expiresDay ? ` · expires ${m.expiresDay}` : ""}</span>
                </div>
              </div>
              <Button size="icon-sm" variant="ghost" aria-label="Delete memory" onClick={() => void remove(m.id)}>
                <Trash2 aria-hidden className="size-4 text-muted-foreground" />
              </Button>
            </li>
          ))
        ) : (
          <li className="py-4"><p className={CAPTION}>No active memories yet. Pulse Coach automatically extracts durable context from your chats.</p></li>
        )}
      </ul>

      {superseded.length > 0 && (
        <details className="border-t border-border pt-3">
          <summary className="cursor-pointer text-sm text-muted-foreground">Superseded memories ({superseded.length})</summary>
          <ul className="mt-2 divide-y divide-border">
            {superseded.map((m) => (
              <li key={m.id} className="flex items-center gap-3 py-2 text-sm text-muted-foreground">
                <span className="min-w-0 flex-1 line-through">{m.text}</span>
                <span className={CAPTION}>{m.category}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
