import { connection } from "next/server"
import { userCtx } from "@/server/queries/common"
import { getCalendarHub } from "@/server/queries/calendarHub"
import { PageShell } from "@/components/shells/PageShell"
import { CalendarView } from "./CalendarView"

export const metadata = { title: "Calendar", description: "Training plans, planned workouts, completed activities, and weekly goals." }

export default async function CalendarPage({ searchParams }: PageProps<"/calendar">) {
  await connection()
  const sp = await searchParams
  const month = typeof sp.m === "string" ? sp.m : undefined
  const planId = typeof sp.plan === "string" ? sp.plan : undefined
  const initialView = sp.v === "week" ? "week" : "month"
  const vm = await getCalendarHub(await userCtx(), { month, planId })

  return (
    <PageShell title="Calendar">
      <CalendarView vm={vm} initialView={initialView} />
    </PageShell>
  )
}
