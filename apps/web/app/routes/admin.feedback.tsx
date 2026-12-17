import { useEffect } from "react";
import { data, Form, Link, useNavigation } from "react-router";
import { captureException } from "@sentry/cloudflare";
import type { Route } from "./+types/admin.feedback";
import { AdminNav } from "~/components/admin-nav";
import { Page, buttonOutline } from "~/components/site";
import { env } from "~/lib/config.server";
import { requireUser } from "~/lib/auth.server";
import { isAdmin } from "~/lib/issues.server";
import { sentryBrowserConfig, SENTRY_ISSUES_URL } from "~/lib/sentry.server";
import { captureInSentry } from "~/lib/diag-client";
import { surveySummary } from "~/lib/site-survey.server";

export function meta() {
  return [{ title: "Feedback and errors · Democracy.io admin" }, { name: "robots", content: "noindex" }];
}

async function requireAdmin(request: Request) {
  const user = await requireUser(env.DB, request);
  if (!isAdmin(user, env.ADMIN_EMAIL)) throw new Response("Not found", { status: 404 });
  return user;
}

interface FeedbackRow {
  id: string;
  created_at: string;
  kind: string;
  message: string;
  page: string | null;
  reply_email: string | null;
  browser: string | null;
  status: string;
  category: string | null;
  github_issue: number | null;
  context: string | null;
  notify_when_fixed: number;
  notified_at: string | null;
  summary: string | null;
}
interface ErrorRow {
  fingerprint: string;
  source: string;
  name: string | null;
  message: string;
  route: string | null;
  count: number;
  last_seen: string;
  status: string;
  github_issue: number | null;
}
interface FormRow {
  bioguide_id: string;
  failures: number;
  attempts: number;
  github_issue: number | null;
  updated_at: string;
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request);
  const [feedback, errors, forms, survey] = await Promise.all([
    env.DB.prepare("SELECT id, created_at, kind, message, page, reply_email, browser, status, category, github_issue, context, summary, notify_when_fixed, notified_at FROM feedback WHERE status NOT IN ('spam', 'archived') ORDER BY (reply_email IS NOT NULL AND status != 'filed') DESC, created_at DESC LIMIT 200").all<FeedbackRow>(),
    env.DB.prepare("SELECT fingerprint, source, name, message, route, count, last_seen, status, github_issue FROM error_groups WHERE status != 'ignored' ORDER BY last_seen DESC LIMIT 100").all<ErrorRow>(),
    env.DB.prepare("SELECT bioguide_id, failures, attempts, github_issue, updated_at FROM form_health WHERE status = 'failing' ORDER BY failures DESC").all<FormRow>(),
    surveySummary(env.DB),
  ]);
  const repo = env.TRIAGE_REPO && env.TRIAGE_GITHUB_TOKEN ? env.TRIAGE_REPO : null;
  return { feedback: feedback.results, errors: errors.results, forms: forms.results, survey, repo, sentry: sentryBrowserConfig(env) ? SENTRY_ISSUES_URL : null };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAdmin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  const id = String(form.get("id") ?? "");
  if (intent === "spam" || intent === "archive") {
    await env.DB.prepare("UPDATE feedback SET status = ? WHERE id = ?").bind(intent, id).run();
    return { ok: intent === "spam" ? "Marked as spam." : "Archived." };
  }
  if (intent === "ignore-error") {
    await env.DB.prepare("UPDATE error_groups SET status = 'ignored' WHERE fingerprint = ?").bind(id).run();
    return { ok: "That error will no longer be filed." };
  }
  if (intent === "sentry-test") {
    // Straight to Sentry, not through our own error_groups, so no triage issue is filed for it.
    captureException(new Error(`Sentry test from /admin/feedback (Worker, ${crypto.randomUUID().slice(0, 6)})`), { tags: { source: "admin-test" } });
    return { ok: "Sent a test error from the Worker and one from this browser. They show up in Sentry within a minute.", sentryTest: true };
  }
  return data({ error: "Unknown action." }, { status: 400 });
}

function IssueLink({ repo, n }: { repo: string | null; n: number | null }) {
  if (!n) return null;
  return repo ? <a href={`https://github.com/${repo}/issues/${n}`}>#{n}</a> : <span>#{n}</span>;
}

const SURVEY_LABEL = { new: "Prefers the new site", old: "Prefers the old site", same: "About the same" } as const;
const STATUS_LABEL: Record<string, string> = { new: "Waiting for triage", filed: "Filed", not_filed: "Not filed", spam: "Spam", archived: "Archived" };

function failedOffices(context: string | null): string[] {
  try {
    const v = (JSON.parse(context ?? "{}") as { failedOffices?: unknown }).failedOffices;
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export default function AdminFeedback({ loaderData, actionData }: Route.ComponentProps) {
  const { feedback, errors, forms, survey, repo, sentry } = loaderData;
  const nav = useNavigation();
  const sentryTest = Boolean(actionData && "sentryTest" in actionData && actionData.sentryTest);
  useEffect(() => {
    if (sentryTest) captureInSentry(new Error(`Sentry test from /admin/feedback (browser, ${crypto.randomUUID().slice(0, 6)})`));
  }, [sentryTest, actionData]);
  // Only the item being changed is disabled while it saves.
  const busy = nav.state !== "idle" ? String(nav.formData?.get("id") ?? "") : null;
  return (
    <Page>
      <main className="mx-auto flex max-w-[1180px] flex-col gap-10 px-6 pt-10 pb-20">
        <div>
          <div className="mb-4">
            <AdminNav />
          </div>
          <h1 className="font-display text-3xl font-bold">Feedback and errors</h1>
          <p className="mt-2 max-w-2xl text-body">
            Every hour, AI sorts new feedback and files bugs and ideas{repo ? <> in <a href={`https://github.com/${repo}/issues`}>{repo}</a></> : " on GitHub"}, along with
            new errors and offices whose forms keep failing. The AI fixer works through those issues. Nothing here needs action; use it to answer
            questions or to see what's going on. Whether sends reach Congress is on <Link to="/admin/sends">Sends</Link>.
          </p>
          {!repo && (
            <p className="mt-3 rounded-lg bg-tint px-4 py-3 text-ink">
              GitHub filing is off: set TRIAGE_REPO and TRIAGE_GITHUB_TOKEN (see docs/feedback-loop.md).
            </p>
          )}
          {actionData && "ok" in actionData && <p role="status" className="mt-4 rounded-lg bg-tint px-4 py-3 text-ink">{actionData.ok}</p>}
          {actionData && "error" in actionData && <p role="alert" className="mt-4 rounded-lg bg-alert-tint px-4 py-3 text-alert-ink">{actionData.error}</p>}
        </div>

        <section aria-labelledby="forms-h">
          <h2 id="forms-h" className="font-display text-2xl font-semibold">Offices with failing forms</h2>
          {forms.length === 0 ? (
            <p className="mt-3 text-body">None right now.</p>
          ) : (
            <ul className="mt-3 flex flex-col gap-1">
              {forms.map((f) => (
                <li key={f.bioguide_id}>
                  <strong>{f.bioguide_id === "_ALL" ? "Every office (outage)" : f.bioguide_id}</strong>: {f.failures} of {f.attempts} failed in 7 days{" "}
                  <IssueLink repo={repo} n={f.github_issue} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="survey-h">
          <h2 id="survey-h" className="font-display text-2xl font-semibold">Old site or new site</h2>
          <p className="mt-2 max-w-2xl text-body">
            Answers to the question on the sent page. They carry no name, email or message, so there is nobody to reply to.
          </p>
          {survey.total === 0 ? (
            <p className="mt-3 text-body">No answers yet.</p>
          ) : (
            <>
              <dl className="mt-4 grid max-w-2xl grid-cols-2 gap-x-6 gap-y-3 tabular-nums sm:grid-cols-4">
                {(
                  [
                    ["Prefer the new site", survey.prefers.new],
                    ["Prefer the old site", survey.prefers.old],
                    ["About the same", survey.prefers.same],
                    ["First-time visitors", survey.firstTime],
                  ] as const
                ).map(([label, n]) => (
                  <div key={label}>
                    <dt className="text-sm text-muted">{label}</dt>
                    <dd className="font-display text-2xl font-semibold">{n.toLocaleString("en-US")}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-3 text-sm text-muted">
                {survey.total.toLocaleString("en-US")} {survey.total === 1 ? "answer" : "answers"} in all, {survey.usedOld.toLocaleString("en-US")} from people who used the old site
                {survey.noPreference > 0 ? ` (${survey.noPreference.toLocaleString("en-US")} of them stopped before saying which they prefer)` : ""}.
              </p>
              {survey.comments.length > 0 && (
                <ul className="mt-4 flex flex-col gap-3">
                  {survey.comments.map((c) => (
                    <li key={c.id} className="rounded-[14px] border border-line p-4">
                      <p className="text-sm text-muted">
                        <strong className="text-ink">{c.usedOld ? (c.prefers ? SURVEY_LABEL[c.prefers] : "Used the old site") : "First time"}</strong> · {c.at.slice(0, 16).replace("T", " ")}
                        {c.browser ? ` · ${c.browser}` : ""}
                      </p>
                      <p className="mt-2 whitespace-pre-wrap text-body">{c.comment}</p>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>

        <section aria-labelledby="fb-h">
          <h2 id="fb-h" className="font-display text-2xl font-semibold">Feedback</h2>
          {feedback.length === 0 ? (
            <p className="mt-3 text-body">No feedback yet.</p>
          ) : (
            <ul className="mt-3 flex flex-col gap-3">
              {feedback.map((f) => (
                <li key={f.id} className="rounded-[14px] border border-line p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm text-muted">
                    <span>
                      <strong className="text-ink">{f.category ?? f.kind}</strong> · {f.created_at.slice(0, 16).replace("T", " ")} · {f.page ?? "no page"}
                      {f.browser ? ` · ${f.browser}` : ""}
                    </span>
                    <span>
                      {STATUS_LABEL[f.status] ?? f.status} <IssueLink repo={repo} n={f.github_issue} />
                    </span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-body">{f.message}</p>
                  {failedOffices(f.context).length > 0 && <p className="mt-1 text-sm text-muted">Offices that rejected the message: {failedOffices(f.context).join(", ")}</p>}
                  {f.summary && <p className="mt-1 text-sm text-muted">Filed as: {f.summary}</p>}
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    {f.reply_email && <a href={`mailto:${encodeURIComponent(f.reply_email)}?subject=${encodeURIComponent("Your Democracy.io feedback")}`}>Reply to {f.reply_email}</a>}
                    {f.notify_when_fixed === 1 && (f.status === "filed" || f.notified_at) && (
                      <span className="text-sm text-muted">
                        {!f.notified_at
                          ? "Gets an email when it's fixed"
                          : f.notified_at.startsWith("failed")
                            ? "The \"it's fixed\" email failed: reply by hand"
                            : f.notified_at.startsWith("declined")
                              ? "Closed without a fix: reply by hand if it helps"
                            : f.notified_at.startsWith("sending")
                              ? "\"It's fixed\" email may not have gone out"
                              : `Told it's fixed ${f.notified_at.replace(/^already told /, "").slice(0, 10)}`}
                      </span>
                    )}
                    <Form method="post" className="flex gap-2">
                      <input type="hidden" name="id" value={f.id} />
                      <button name="intent" value="archive" className={buttonOutline} disabled={busy === f.id}>Archive</button>
                      <button name="intent" value="spam" className={buttonOutline} disabled={busy === f.id}>Spam</button>
                    </Form>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="err-h">
          <h2 id="err-h" className="font-display text-2xl font-semibold">Errors</h2>
          {sentry ? (
            <div className="mt-2 flex max-w-2xl flex-wrap items-center gap-x-4 gap-y-2 text-body">
              <p>
                Errors also go to <a href={sentry}>Sentry</a>, with readable stack traces and the steps before each one (personal details stripped).
              </p>
              <Form method="post">
                <button name="intent" value="sentry-test" className={buttonOutline} disabled={nav.state !== "idle"}>Send a test error</button>
              </Form>
            </div>
          ) : (
            <p className="mt-2 max-w-2xl text-body">Sentry is off (no SENTRY_DSN), so errors are only recorded here.</p>
          )}
          {errors.length === 0 ? (
            <p className="mt-3 text-body">No errors recorded.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-[15px]">
                <thead className="text-sm text-muted">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Error</th>
                    <th className="py-2 pr-4 font-medium">Where</th>
                    <th className="py-2 pr-4 font-medium">Count</th>
                    <th className="py-2 pr-4 font-medium">Last seen</th>
                    <th className="py-2 font-medium"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {errors.map((e) => (
                    <tr key={e.fingerprint} className="border-t border-line align-top">
                      <td className="py-2 pr-4">
                        <code className="text-[13px]">{e.name ? `${e.name}: ` : ""}{e.message.slice(0, 200)}</code> <IssueLink repo={repo} n={e.github_issue} />
                      </td>
                      <td className="py-2 pr-4 text-muted">{e.source}{e.route ? ` ${e.route}` : ""}</td>
                      <td className="py-2 pr-4">{e.count}</td>
                      <td className="py-2 pr-4 text-muted">{e.last_seen.slice(0, 16).replace("T", " ")}</td>
                      <td className="py-2">
                        <Form method="post">
                          <input type="hidden" name="id" value={e.fingerprint} />
                          <button name="intent" value="ignore-error" className="cursor-pointer text-link underline" disabled={busy === e.fingerprint}>Ignore</button>
                        </Form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </Page>
  );
}
