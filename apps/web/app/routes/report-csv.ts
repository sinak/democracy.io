import type { Route } from "./+types/report-csv";
import { env } from "~/lib/config.server";
import { cacheReports, readReport } from "~/lib/reports.server";
import { reportCsv } from "~/lib/report-stats.server";

export async function loader({ params }: Route.LoaderArgs) {
  const report = await readReport(env, params.month, null);
  return new Response(reportCsv(report.stats), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="democracy-${report.month}.csv"`,
      "Cache-Control": cacheReports,
    },
  });
}
