import { useState } from "react";
import { data, Form, Link, useNavigation } from "react-router";
import type { Route } from "./+types/admin.report";
import { AdminNav } from "~/components/admin-nav";
import { Page, buttonOutline, buttonPrimary, inputClass } from "~/components/site";
import { ReportArticle } from "~/components/report";
import { env, required } from "~/lib/config.server";
import { llmFromEnv } from "~/lib/moderation.server";
import { changePublication, draftReport, getReport, previewToken, releaseTime, requireReportsAdmin, saveReport } from "~/lib/reports.server";
import { reportSuggestions } from "~/lib/report-stats.server";
import { storyProblems } from "~/lib/report-story.server";

export function meta() {
  return [{ title: "Review report · Democracy.io admin" }, { name: "robots", content: "noindex" }];
}

const eastern = (at: Date) => at.toLocaleDateString("en-US", {
  timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric",
});

async function load(request: Request, month: string) {
  await requireReportsAdmin(env, request);
  const r = await getReport(env.DB, month, true);
  if (!r) throw new Response("Not found", { status: 404 });
  return r;
}

export async function loader({ request, params: { month } }: Route.LoaderArgs) {
  const report = await load(request, month);
  const release = releaseTime(month);
  const published = !!report.publish_at && report.publish_at <= new Date().toISOString();
  const token = published ? "" : await previewToken(required("SESSION_SECRET"), month);
  return {
    report, published, schedule: release.getTime() > Date.now() ? eastern(release) : null,
    preview: token && `${new URL(request.url).origin}/reports/${month}?preview=${token}`,
    warnings: storyProblems(report.stats, report),
    suggestions: report.status === "draft" ? await reportSuggestions(env.DB, month) : [],
  };
}

export async function action({ request, params: { month } }: Route.ActionArgs) {
  const r = await load(request, month);
  const form = await request.formData();
  const intent = form.get("intent");
  const conflict = () => data({ message: "Could not save. Reload to check the current edition and check all fields." }, { status: 409 });
  if (form.get("revision") !== r.updated_at) return conflict();
  if (intent === "unpublish" || intent === "schedule" || intent === "now") {
    if (intent !== "unpublish" && storyProblems(r.stats, r).length && !form.has("override"))
      return data({ message: "Review the warnings before approving." }, { status: 400 });
    return await changePublication(env.DB, r, intent) ? { message: "Publication updated." } : conflict();
  }
  if (r.status !== "draft") return conflict();
  if (intent === "rewrite" && form.get("confirm") === "yes") {
    return await draftReport(env.DB, month, llmFromEnv(env), { revision: r.updated_at }) ? { message: "Draft regenerated." } : conflict();
  }
  if (intent === "save" && await saveReport(env.DB, r, form)) return { message: "Draft saved." };
  return conflict();
}

export default function Review({ loaderData: d, actionData }: Route.ComponentProps) {
  const r = d.report;
  const draft = r.status === "draft";
  const busy = useNavigation().state !== "idle";
  const [editing, setEditing] = useState("");
  const unsaved = editing === r.updated_at;
  const revision = <input type="hidden" name="revision" value={r.updated_at} />;
  return <Page>
    <main id="content" className="mx-auto max-w-4xl px-5 pt-8 pb-20 sm:px-8">
      <AdminNav />
      <div key={r.updated_at} className="mx-auto my-8 max-w-3xl space-y-5">
        <h2 className="font-display text-2xl font-semibold">
          {r.month} · {draft ? "Draft" : d.published ? "Published" : `Scheduled for ${eastern(new Date(r.publish_at!))} at 9 AM Eastern`}
        </h2>
        {actionData && <p role="status">{actionData.message}</p>}
        {draft && r.model === "template" && <p className="bg-tint p-3">Template draft. AI writing was unavailable or failed validation.</p>}
        {d.preview ? <label className="grid gap-1">Private reporter link · valid for 14 days
          <input className={inputClass} readOnly onFocus={e => e.target.select()} value={d.preview} />
        </label> : <Link to={`/reports/${r.month}`}>View published report</Link>}
        {d.suggestions.length > 0 && <details>
          <summary className="cursor-pointer font-medium">Suggested issues with at least 5 letters</summary>
          <ul className="my-2">{d.suggestions.map((s,i) => <li key={i}>{s.name} · {s.letters}</li>)}</ul>
          <Link to="/admin/issues">Review issues</Link> and start over to include approved issues.
        </details>}
        {draft && <details>
          <summary className="cursor-pointer font-medium text-link">Edit story and requests</summary>
          <Form method="post" onChange={() => setEditing(r.updated_at)} className="mt-4 grid gap-4">
            {revision}
            <label className="grid gap-1">Headline<input required name="headline" className={inputClass} defaultValue={r.headline} maxLength={100} /></label>
            <label className="grid gap-1">Dek<textarea required name="dek" className={inputClass} defaultValue={r.dek} maxLength={260} /></label>
            {r.sections.map((s,i) => <fieldset key={i} className="grid min-w-0 gap-2">
              <legend className="mb-2 font-semibold">Section {i + 1}</legend>
              <label className="grid gap-1">Heading<input required name={`heading-${i}`} defaultValue={s.heading} maxLength={100} className={inputClass} /></label>
              {s.paragraphs.map((p,j) => <label key={j} className="grid gap-1">Paragraph {j + 1}
                <textarea required name={`paragraph-${i}-${j}`} defaultValue={p} maxLength={500} rows={4} className={inputClass} />
              </label>)}
            </fieldset>)}
            <p>Matching labels merge within a topic and position. Only this edition changes. Check every label for private details.</p>
            {r.stats.topics.filter(t => t.asks.length).map(t => <fieldset key={t.slug} className="grid min-w-0 gap-2">
              <legend className="font-semibold">{t.name}</legend>
              {t.asks.map((a,i) => <label className="grid gap-1" key={i}>{a.position} · {a.letters} letters
                <input required name={`ask-${t.slug}-${i}`} defaultValue={a.label} maxLength={90} className={inputClass} />
              </label>)}
            </fieldset>)}
            <button className={buttonPrimary} name="intent" value="save" disabled={busy}>Save edits and check numbers</button>
          </Form>
        </details>}
        {draft && <details>
          <summary className="cursor-pointer font-medium text-danger">Start over</summary>
          <Form method="post" className="mt-3 grid justify-items-start gap-3">
            {revision}
            <label><input required type="checkbox" name="confirm" value="yes" /> Discard all edits and recount this month.</label>
            <button name="intent" value="rewrite" className={buttonOutline} disabled={busy}>Confirm and rewrite</button>
          </Form>
        </details>}
        <Form method="post" className="flex flex-wrap items-center gap-3">
          {revision}
          {unsaved && <p role="status" className="w-full">Save your changes before publishing.</p>}
          {draft ? <>
            {d.warnings.length > 0 && <div role="alert" className="w-full space-y-2 bg-alert-tint p-4 text-alert-ink">
              <strong>Check before publishing</strong>
              <ul>{d.warnings.map(w => <li key={w}>{w}</li>)}</ul>
              <label><input type="checkbox" name="override" required /> I reviewed these warnings and approve the saved text.</label>
            </div>}
            {d.schedule && <button disabled={busy || unsaved} name="intent" value="schedule" className={buttonPrimary}>Publish on {d.schedule} at 9 AM Eastern</button>}
            <button disabled={busy || unsaved} name="intent" value="now" className={buttonOutline}>Publish now</button>
          </> : <button disabled={busy} name="intent" value="unpublish" className={buttonOutline}>Unpublish</button>}
        </Form>
        {busy && <p role="status">Updating report…</p>}
      </div>
      <ReportArticle report={r} csv={d.published ? `/reports/${r.month}.csv` : undefined} />
    </main>
  </Page>;
}
