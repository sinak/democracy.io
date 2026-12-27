import type { Route } from "./+types/report-csv";
import { env } from "~/lib/config.server";
import { cacheReports, getReport } from "~/lib/reports.server";
import { reportCsv } from "~/lib/report-stats.server";

export async function loader({ params }: Route.LoaderArgs) {
  const report = await getReport(env.DB, params.month);
  if (!report) throw new Response("Not found", { status: 404, headers: { "Cache-Control": "private, no-store" } });
  return new Response(reportCsv(report.stats), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="democracy-${report.month}.csv"`,
      "Cache-Control": cacheReports,
    },
  });
}
