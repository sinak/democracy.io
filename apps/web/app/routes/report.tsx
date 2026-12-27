import { data } from "react-router";
import type { Route } from "./+types/report";
import { Page, SITE_URL } from "~/components/site";
import { ReportArticle } from "~/components/report";
import { env } from "~/lib/config.server";
import { cacheReports, readReport } from "~/lib/reports.server";
import { ogImagePath, ogVersion, reportImageLine, siteOrigin, socialMeta } from "~/lib/og/meta";

export async function loader({ request, params }: Route.LoaderArgs) {
  const token = new URL(request.url).searchParams.get("preview");
  const report = await readReport(env, params.month, token);
  const headers = new Headers({ "Cache-Control": token || report.stats.campaign.campaigns.some(c => c.kind === "Democracy.io campaign") ? "private, no-store" : cacheReports });
  if (token) headers.set("X-Robots-Tag", "noindex, nofollow");
  return data({ report, preview: !!token }, { headers });
}

export function headers({ loaderHeaders, errorHeaders }: Route.HeadersArgs) {
  return errorHeaders ?? loaderHeaders;
}

export function meta({ loaderData: d, matches }: Route.MetaArgs) {
  if (!d || d.preview) return [{ title: "Report preview · Democracy.io" }, { name: "robots", content: "noindex, nofollow" }];
  const { month, headline, dek } = d.report;
  const path = "/reports/" + month;
  return [
    { title: headline + " · Democracy.io" }, { name: "description", content: dek },
    { tagName: "link", rel: "canonical", href: SITE_URL + path },
    ...socialMeta({ origin: siteOrigin(matches), path, type: "article", title: headline, description: dek,
      image: ogImagePath("report", month, ogVersion(month, headline, reportImageLine(dek))) }),
  ];
}

export default function Report({ loaderData: { report, preview } }: Route.ComponentProps) {
  return <Page>
    <main tabIndex={-1} className="mx-auto max-w-4xl px-5 pt-10 pb-20 sm:px-8">
      {preview && <p className="mx-auto mb-6 max-w-3xl bg-tint p-4 font-semibold">Preview, not yet published</p>}
      <ReportArticle report={report} csv={preview ? undefined : `/reports/${report.month}.csv`} />
    </main>
  </Page>;
}
