import { connection } from "next/server"
import { todayOf, userCtx } from "@/server/queries/common"
import { getDataCatalogue } from "@/server/queries/dataCatalogue"
import { PageShell } from "@/components/shells/PageShell"
import { DataCatalogueView } from "./DataCatalogueView"

export const metadata = { title: "All Data", description: "Complete catalogue of all raw metrics and calculated indices across 6 categories." }

export default async function DataPage() {
  await connection()
  const ctx = await userCtx()
  const vm = await getDataCatalogue(ctx, todayOf(ctx))

  return (
    <PageShell title="All Data">
      <DataCatalogueView vm={vm} />
    </PageShell>
  )
}
