import { connection } from "next/server"
import { listAllMemories } from "@/server/coach/memory"
import { userCtx } from "@/server/queries/common"
import { DetailShell } from "@/components/shells/DetailShell"
import { SectionShell } from "@/components/shells/SectionShell"
import { MemoryClient } from "./MemoryClient"

export const metadata = { title: "Coach Memory" }

export default async function CoachMemoryPage() {
  await connection()
  const ctx = await userCtx()
  const memories = await listAllMemories(ctx.db, ctx.userId)
  return (
    <DetailShell
      title="Coach Memory"
      subtitle="Durable context remembered across chats"
      backHref="/coach"
      primary={
        <SectionShell variant="card" title="Saved memories">
          <MemoryClient
            memories={memories.map((m) => ({
              id: m.id,
              text: m.text,
              category: m.category,
              status: m.status,
              sourceDay: m.sourceDay,
              expiresDay: m.expiresDay,
            }))}
          />
        </SectionShell>
      }
    />
  )
}
