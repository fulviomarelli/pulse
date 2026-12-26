"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRight, Search } from "lucide-react"
import { cn } from "@/lib/utils"
import type { DataCatalogueVM } from "@/server/queries/dataCatalogue"
import { CAPTION, StatusChip } from "@/components/metrics/primitives"
import { CARD_MATERIAL } from "@/components/ui/card"
import { Input } from "@/components/ui/input"

export function DataCatalogueView({ vm }: { vm: DataCatalogueVM }) {
  const [query, setQuery] = React.useState("")
  const [showEmpty, setShowEmpty] = React.useState(false)
  const q = query.trim().toLowerCase()

  const filteredGroups = vm.groups
    .map((g) => ({
      ...g,
      items: g.items.filter((it) => {
        if (!showEmpty && !it.hasData) return false
        if (!q) return true
        return it.label.toLowerCase().includes(q) || it.key.toLowerCase().includes(q) || g.label.toLowerCase().includes(q)
      }),
    }))
    .filter((g) => g.items.length > 0)

  return (
    <div className="space-y-6">
      {/* Search + Show empty toggle */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search metrics, indices, vitals…"
            className="pl-9"
          />
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-xs font-medium ring-1 ring-border">
          <input type="checkbox" checked={showEmpty} onChange={(e) => setShowEmpty(e.target.checked)} className="size-3.5" />
          <span>Show empty ({vm.totalCount - vm.withDataCount})</span>
        </label>
        <span className={CAPTION}>
          {vm.withDataCount} / {vm.totalCount} active
        </span>
      </div>

      {filteredGroups.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted-foreground">No metrics match your filter.</p>
      ) : (
        filteredGroups.map((g) => (
          <section key={g.key} className="space-y-3">
            <div>
              <h2 className="text-base font-semibold">{g.label}</h2>
              <p className={CAPTION}>{g.description}</p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {g.items.map((it) => (
                <Link
                  key={it.key}
                  href={it.href}
                  className={cn(
                    CARD_MATERIAL,
                    "flex items-center justify-between gap-3 p-3.5 transition-colors hover:bg-foreground/[0.04]",
                    !it.hasData && "opacity-60",
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="truncate text-[13px] font-medium text-foreground-secondary">{it.label}</p>
                    <p className="flex items-baseline gap-1.5">
                      <span className="font-numeric text-2xl leading-none font-bold tabular-nums">{it.valueText}</span>
                      {it.unit && <span className="text-xs text-muted-foreground">{it.unit}</span>}
                    </p>
                    {it.caption && (
                      <div className="pt-0.5">
                        {it.tone !== "neutral" ? (
                          <StatusChip tone={it.tone}>{it.caption}</StatusChip>
                        ) : (
                          <p className={CAPTION}>{it.caption}</p>
                        )}
                      </div>
                    )}
                  </div>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  )
}
