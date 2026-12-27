import { Link } from "react-router";
import type { Route } from "./+types/reports";
import { Page, SITE_URL } from "~/components/site";
import { monthName } from "~/components/report";
import { env } from "~/lib/config.server";
import { listReports } from "~/lib/reports.server";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export function loader() {
  return listReports(env.DB);
}

export function headers() {
  return { "Cache-Control": "public, max-age=300, s-maxage=900" };
}

export function meta({ matches }: Route.MetaArgs) {
  const title = "Monthly reports · Democracy.io";
  const description = "What people wrote to Congress about through Democracy.io, month by month.";
  return [{ title }, { name: "description", content: description }, { tagName: "link", rel: "canonical", href: SITE_URL + "/reports" },
    ...siteSocialMeta("reports", { origin: siteOrigin(matches), path: "/reports", title, description })];
}

export default function Reports({ loaderData }: Route.ComponentProps) {
  return <Page>
    <main id="content" tabIndex={-1} className="mx-auto max-w-3xl px-6 pt-12 pb-20">
      <h1 className="font-display text-4xl font-bold">Monthly reports</h1>
      {!loaderData.length && <p className="mt-5 text-body">No reports have been published yet.</p>}
      {loaderData.map(r => <article key={r.month} className="mt-8 border-t border-ink pt-4">
        <time dateTime={r.month} className="font-medium text-muted">{monthName(r.month)}</time>
        <h2 className="mt-2 font-display text-3xl font-semibold"><Link to={`/reports/${r.month}`}>{r.headline}</Link></h2>
        <p className="mt-2 text-lg text-body">{r.dek}</p>
      </article>)}
    </main>
  </Page>;
}
