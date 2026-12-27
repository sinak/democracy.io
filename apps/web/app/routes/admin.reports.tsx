import { data, Form, Link, redirect, useNavigation } from "react-router";
import { monthName } from "~/components/report";
import type { Route } from "./+types/admin.reports";
import { AdminNav } from "~/components/admin-nav";
import { Page, inputClass, buttonPrimary } from "~/components/site";
import { env } from "~/lib/config.server";
import { llmFromEnv } from "~/lib/moderation.server";
import { draftReport, finishedMonth, listReports, requireReportsAdmin } from "~/lib/reports.server";
import { monthStart } from "~/lib/report-stats.server";

export function meta() {
  return [{ title: "Reports · Democracy.io admin" }, { name: "robots", content: "noindex" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireReportsAdmin(env, request);
  const now = new Date().toISOString();
  return { reports: await listReports(env.DB, true), latest: monthStart(now.slice(0,7), -1).slice(0,7), now };
}

export async function action({ request }: Route.ActionArgs) {
  await requireReportsAdmin(env, request);
  const month = String((await request.formData()).get("month"));
  if (!finishedMonth(month)) return data({ error: "Choose a finished month." }, { status: 400 });
  await draftReport(env.DB, month, llmFromEnv(env));
  return redirect("/admin/reports/" + month);
}

export default function Reports({ loaderData: d, actionData }: Route.ComponentProps) {
  const nav = useNavigation();
  return <Page>
    <main className="mx-auto max-w-4xl px-6 py-12">
      <AdminNav />
      <h1 className="mt-5 font-display text-4xl font-bold">Monthly reports</h1>
      <Form method="post" className="my-8 flex flex-wrap items-end gap-3">
        <label className="grid gap-1">Finished month
          <input type="month" name="month" required max={d.latest} defaultValue={d.latest} className={inputClass} />
        </label>
        <button className={buttonPrimary} disabled={nav.state !== "idle"}>{nav.state === "idle" ? "Create or open draft" : "Opening…"}</button>
      </Form>
      {actionData && <p role="alert" className="bg-alert-tint p-3 font-medium text-danger">{actionData.error}</p>}
      <ul className="divide-y divide-line">
        {d.reports.map(r => <li className="py-4" key={r.month}>
          <p className="text-muted">{monthName(r.month)} · {!r.publish_at ? "Draft" : r.publish_at > d.now ? "Scheduled" : "Published"}</p>
          <Link to={`/admin/reports/${r.month}`} className="font-display text-2xl">{r.headline}</Link>
        </li>)}
      </ul>
    </main>
  </Page>;
}
