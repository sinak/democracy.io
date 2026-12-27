import { useEffect, useRef, useState } from "react";
import { data, Form, Link, useBeforeUnload, useBlocker, useNavigate, useNavigation, type ShouldRevalidateFunctionArgs } from "react-router";
import type { Route } from "./+types/admin.report";
import { AdminNav } from "~/components/admin-nav";
import { Page, buttonOutline, buttonPrimary, inputClass } from "~/components/site";
import { CopyCode } from "~/components/copy-code";
import { monthName, ReportArticle } from "~/components/report";
import { askCoverage } from "~/lib/asks.server";
import { env, required } from "~/lib/config.server";
import { llmFromEnv } from "~/lib/moderation.server";
import { changePublication, displayCampaigns, draftReport, pageStats, finishedMonth, getReport, previewToken, releaseTime, requireReportsAdmin, saveReport } from "~/lib/reports.server";
import { liveCounts, reportSuggestions } from "~/lib/report-stats.server";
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
  const token = published ? "" : await previewToken(required("SESSION_SECRET"), month, report.preview_id);
  const live = await liveCounts(env.DB, month);
  const [suggestions, coverage] = report.status === "draft"
    ? await Promise.all([reportSuggestions(env.DB, month), askCoverage(env.DB, month)]) : [[], null];
  return {
    report: { ...report, stats: await pageStats(env.DB, report.stats) }, names: report.stats.campaign.campaigns.map(c => c.name), published, schedule: release.getTime() > Date.now() ? eastern(release) : null,
    preview: token && `${new URL(request.url).origin}/reports/${month}?preview=${token}`,
    warnings: storyProblems(report.stats, report),
    suggestions, coverage, live: { ...live, campaigns: await displayCampaigns(env.DB, live.campaigns) },
  };
}

export async function action({ request, params: { month } }: Route.ActionArgs) {
  const r = await load(request, month);
  const form = await request.formData();
  const intent = form.get("intent");
  const feedback = (message: string, status = 200, values?: Record<string, string>) => data({ message, values, error: status >= 400 }, { status });
  const values: Record<string, string> = {};
  for (const [key, value] of form) {
    if (typeof value === "string" && /^(headline$|dek$|heading-|paragraph-|ask-|copy-|cite-)/.test(key)) values[key] = value;
  }
  const conflict = () => feedback("This edition changed. Copy any unsaved edits before you reload to check the current edition.", 409, intent === "save" ? values : undefined);
  const invalid = (message: string) => feedback(message, 400);
  if (form.get("revision") !== r.updated_at) return conflict();
  if (intent === "unpublish" || intent === "schedule" || intent === "now") {
    if ((intent === "unpublish") !== (r.status === "approved")) return invalid("This publication option is unavailable.");
    if (intent === "schedule" && releaseTime(month) <= new Date()) return invalid("The scheduled time has passed. Choose Publish now.");
    if (intent !== "unpublish" && storyProblems(r.stats, r).length && !form.has("override"))
      return invalid("Review the warnings before approving.");
    return await changePublication(env.DB, r, intent) ? feedback("Publication updated.") : conflict();
  }
  if (r.status !== "draft") return invalid("Unpublish this edition before editing.");
  if (intent === "rewrite") {
    if (!finishedMonth(month)) return invalid("Wait until the month ends in UTC to start over.");
    if (form.get("confirm") !== "yes") return invalid("Confirm that you want to discard your edits.");
    return await draftReport(env.DB, month, llmFromEnv(env), { revision: r.updated_at }) ? feedback("Draft regenerated.") : conflict();
  }
  if (intent !== "save") return invalid("Choose an editing action.");
  const result = await saveReport(env.DB, r, form);
  if (typeof result === "boolean") return result ? feedback("Draft saved.") : conflict();
  return feedback(result.error, 400, values);
}

// Keep the original form structure and revision if another reviewer has
// rewritten or published the edition. Never retry against a newer revision.
export function shouldRevalidate({ actionStatus, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  return actionStatus === 409 ? false : defaultShouldRevalidate;
}

export default function Review({ loaderData: d, actionData }: Route.ComponentProps) {
  const r = d.report;
  const draft = r.status === "draft";
  const busy = useNavigation().state !== "idle";
  const [editing, setEditing] = useState("");
  const navigate = useNavigate();
  const [reset, setReset] = useState(0);
  function discard() {
    setEditing("");
    setReset(n => n + 1);
    // Clear rejected action values and reload the latest saved revision after a conflict.
    void navigate(".", { replace: true, preventScrollReset: true });
  }
  const status = useRef<HTMLParagraphElement>(null);
  // A save changes the revision, which remounts the status line below.
  useEffect(() => { status.current?.focus(); }, [actionData, r.updated_at]);
  const values = actionData?.values;
  const unsaved = editing === r.updated_at || !!values;
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    unsaved && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (window.confirm("Leave this page and discard your unsaved edits?")) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  useBeforeUnload(event => {
    if (unsaved) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  const revision = <input type="hidden" name="revision" value={r.updated_at} />;
  return <Page>
    <main className="mx-auto max-w-4xl px-5 pt-8 pb-20 sm:px-8">
      <AdminNav />
      <div key={r.updated_at} className="mx-auto my-8 max-w-3xl space-y-5">
        <h1 className="font-display text-2xl font-semibold">
          {monthName(r.month)} · {draft ? "Draft" : d.published ? "Published" : `Scheduled for ${eastern(new Date(r.publish_at!))} at 9 AM Eastern`}
        </h1>
        {actionData && <p ref={status} role={actionData.error ? "alert" : "status"} tabIndex={-1}
          className={actionData.error ? "bg-alert-tint p-3 font-medium text-danger" : undefined}>{actionData.message}</p>}
        {draft && r.model === "template" && <p className="bg-tint p-3">Template draft. AI writing was unavailable or failed validation.</p>}
        {d.preview ? <div>
          <p className="mb-1">Private reporter link · valid for 14 days. Edits keep this link. Start over and Unpublish revoke it.</p>
          <div className="grid grid-cols-1 gap-2">
            <CopyCode code={d.preview} label="Private reporter link" rows={2} buttonText="Copy link" />
          </div>
        </div> : <Link to={`/reports/${r.month}`}>View published report</Link>}
        {d.live && <details>
          <summary className="cursor-pointer font-semibold">Live letter counts · admin only</summary>
          <p className="mt-2">Written by senders {d.live.written} · Campaigns {d.live.campaign} · Can’t tell {d.live.unknown}</p>
          <ul className="mt-2 space-y-1 [overflow-wrap:anywhere]">
            {d.live.campaigns.map((c,i) => <li key={i}>{c.name} · {c.kind} · {c.area} · {c.letters} letters</li>)}
          </ul>
        </details>}
        {d.coverage && <section className="space-y-2">
          <h2 className="font-semibold">Current request coverage</h2>
          <p>{d.coverage.read} letters read for requests, including {d.coverage.none} with no specific request and {d.coverage.unusable} with unusable labels.</p>
          <p>{d.coverage.waiting} still waiting. {d.coverage.excluded} sent before request tracking began or without text.</p>
          {r.waiting > 0 && <p>{r.waiting} letters were waiting when this draft was made. Start over to include them.</p>}
          {d.coverage.waiting > 0 && <p>Start over later to include the waiting letters once they’ve been read.</p>}
        </section>}
        {d.suggestions.length > 0 && <details>
          <summary className="cursor-pointer font-medium">Suggested issues with at least 5 letters</summary>
          <ul className="my-2">{d.suggestions.map((s,i) => <li key={i}>{s.name} · {s.letters}</li>)}</ul>
          <Link to="/admin/issues">Review issues</Link> and start over to include approved issues.
        </details>}
        {draft && <details open={values ? true : undefined}>
          <summary className="cursor-pointer font-medium text-link">Edit story, requests and campaign names</summary>
          <Form key={reset + (values ? "-rejected" : "-saved")} method="post" onChange={() => setEditing(r.updated_at)}>
            <fieldset disabled={busy} className="mt-4 grid min-w-0 gap-4">
              {revision}
              <label className="grid gap-1">Headline<input required name="headline" className={inputClass} defaultValue={values?.headline ?? r.headline} maxLength={100} /></label>
              <label className="grid gap-1">Dek<textarea required name="dek" className={inputClass} defaultValue={values?.dek ?? r.dek} maxLength={260} /></label>
              {r.sections.map((s,i) => <fieldset key={i} className="grid min-w-0 gap-2">
                <legend className="mb-2 font-semibold">Section {i + 1} · {s.group || "Overview"}</legend>
                {r.briefs.some(b => b.slug === s.topic && b.sources.length) && <label>
                  <input type="checkbox" name={`cite-${i}`} defaultChecked={values ? !!values[`cite-${i}`] : s.cite} /> Keep news links for this section
                </label>}
                <label className="grid gap-1">Heading<input required name={`heading-${i}`} defaultValue={values?.[`heading-${i}`] ?? s.heading} maxLength={100} className={inputClass} /></label>
                {s.paragraphs.map((p,j) => <label key={j} className="grid gap-1">Paragraph {j + 1}
                  <textarea required name={`paragraph-${i}-${j}`} defaultValue={values?.[`paragraph-${i}-${j}`] ?? p} maxLength={500} rows={4} className={inputClass} />
                </label>)}
              </fieldset>)}
              <p>Matching labels merge within a policy area and group. Use 2 to 10 words and include the direction of the request. Only this edition changes. Check every label for private details.</p>
              {(["written", "campaign"] as const).map(group => r.stats[group].areas.map(t => <fieldset key={group + t.slug} className="grid min-w-0 gap-2">
                <legend className="font-semibold">{t.name} · {group === "written" ? "Written by senders" : "Campaigns"}</legend>
                {t.asks.map((a,i) => <label className="grid gap-1" key={i}>Request {i + 1} · {a.letters} letters
                  <input required name={`ask-${group}-${t.slug}-${i}`} defaultValue={values?.[`ask-${group}-${t.slug}-${i}`] ?? a.label} maxLength={90} className={inputClass} />
                </label>)}
              </fieldset>))}
              {r.stats.campaign.campaigns.map((c,i) => <label key={i} className="grid gap-1">
                {c.kind} · {c.area} · {c.letters} letters
                {c.href && <span className="text-sm">Readers see “{c.name}” while its page is public. This name replaces it if the page comes down.</span>}
                <input required name={`copy-${i}`} defaultValue={values?.[`copy-${i}`] ?? d.names[i]} maxLength={90} className={inputClass} />
              </label>)}
              <button className={buttonPrimary} name="intent" value="save" disabled={busy}>Save edits and check numbers</button>
              {unsaved && <button type="button" className={buttonOutline} onClick={discard}>Discard changes</button>}
            </fieldset>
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
          {unsaved && <p role="status" className="w-full">Save or discard your changes before publishing.</p>}
          {draft ? <>
            {d.warnings.length > 0 && <div role="alert" className="w-full space-y-2 bg-alert-tint p-4 text-alert-ink">
              <strong>Check before publishing</strong>
              <ul>{d.warnings.map(w => <li key={w}>{w}</li>)}</ul>
              <label><input type="checkbox" name="override" required /> I reviewed these warnings and approve the saved text.</label>
            </div>}
            {d.schedule && <button disabled={busy || unsaved} name="intent" value="schedule" className={buttonPrimary}>Publish on {d.schedule} at 9 AM Eastern</button>}
            <button disabled={busy || unsaved} name="intent" value="now" className={buttonOutline}>Publish now</button>
          </> : <>
            <button disabled={busy} name="intent" value="unpublish" className={buttonOutline}>Unpublish</button>
            <p>Copies already loaded can stay visible for up to 15 minutes, and share images for up to an hour.</p>
          </>}
        </Form>
        {busy && <p role="status">Updating report…</p>}
      </div>
      <ReportArticle nested report={r} csv={d.published ? `/reports/${r.month}.csv` : undefined} />
    </main>
  </Page>;
}
