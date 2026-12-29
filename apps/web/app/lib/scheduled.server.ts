// Cron jobs: hourly cleanup, moderation of pending public letters, tagging
// messages with specific issues, and
// the weekly moderation digest (Mondays 14:00 UTC).
import { captureException } from "@sentry/cloudflare";
import { llmFromEnv, moderate, reviewsSince } from "./moderation.server";
import { tagAsks } from "./asks.server";
import { monthlyDraft } from "./reports.server";
import { jumpAlerts } from "./jump-alert.server";
import { tagSpecificIssues } from "./issues.server";
import { checkFormHealth, emailFixedReports, feedbackDigest, fileErrors, triageFeedback } from "./triage.server";
import { recordError } from "./feedback.server";
import { surveyDigestLine, surveySummary } from "./site-survey.server";
import { getLegislatorData } from "./legislators.server";
import { refreshMemberBills } from "./bills.server";
import { refreshTopicBriefs } from "./news.server";
import { checkAlerts } from "./alerts.server";
import { updateSendCounts } from "./send-counts.server";
import { WEEKLY_DIGEST_CRON } from "./cron";
import { senderAddress } from "./email-address";
import { expireBatchCopies } from "./batch-letters.server";
import { runHeldLetters } from "./held-letters.server";
import { EXPIRED_CLAIM } from "./send-claims.server";
import { heldDeps } from "./held-letters-env.server";
import { publicText } from "./letter";

async function runHeld() {
  const deps = heldDeps();
  if (deps) await runHeldLetters(deps);
}

async function refreshBills(env: CronEnv) {
  if (!env.CONGRESS_API_KEY) return;
  const { index } = await getLegislatorData();
  await refreshMemberBills(env.DB, index.all.map((l) => l.bioguideId), { apiKey: env.CONGRESS_API_KEY, baseUrl: env.CONGRESS_API_BASE });
}

interface CronEnv {
  DB: D1Database;
  ADMIN_EMAIL?: string;
  EMAIL?: { send(m: { to: string; from: string | { name: string; email: string }; subject: string; text: string }): Promise<unknown> };
  EMAIL_FROM?: string;
  OPENROUTER_BASE_URL?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL?: string;
  OPENROUTER_STRONG_MODEL?: string;
  TRIAGE_GITHUB_TOKEN?: string;
  TRIAGE_REPO?: string;
  SITE_URL?: string;
  IP_SALT?: string;
  CONGRESS_API_KEY?: string;
  CONGRESS_API_BASE?: string;
  OPENROUTER_RESEARCH_MODEL?: string;
}

export async function runScheduledJobs(env: CronEnv, cron: string): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch([
    // Expiry must work even if the session secret or another hourly step is unavailable.
    expireBatchCopies(env.DB, now),
    // Kept a day past expiry so "Get a new link" on a dead link still knows where it was going.
    env.DB.prepare("DELETE FROM sign_in_tokens WHERE expires_at < ?").bind(daysAgo(1)),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM pending_sends WHERE expires_at < ?").bind(now),
    // Feedback is kept for a year; error groups nobody filed fade after 90 days.
    env.DB.prepare("DELETE FROM feedback WHERE created_at < ?").bind(daysAgo(365)),
    env.DB.prepare("DELETE FROM site_survey WHERE created_at < ?").bind(daysAgo(365)),
    env.DB.prepare("DELETE FROM error_groups WHERE last_seen < ? AND github_issue IS NULL").bind(daysAgo(90)),
    // The IP hash is only for rate limits and abuse; it doesn't need to outlive a month.
    env.DB.prepare("UPDATE feedback SET ip_hash = NULL WHERE created_at < ? AND ip_hash IS NOT NULL").bind(daysAgo(30)),
  ]);
  try {
    await env.DB.prepare(`DELETE FROM send_claims WHERE ${EXPIRED_CLAIM}`).bind(now).run();
  } catch (err) {
    console.error("Send claim cleanup failed", (err as Error).name);
  }
  await moderatePendingLetters(env);
  await tagSpecificIssues(env.DB, llmFromEnv(env)).catch(() => undefined);
  // Retire old reCAPTCHA holds before this hour's counts and form-health checks.
  await runHeld().catch((e) => {
    captureException(e, { tags: { source: "cron", step: "heldLetters" } });
    return recordError(env.DB, { source: "cron", name: (e as Error).name, message: `heldLetters: ${(e as Error).message}`, stack: (e as Error).stack });
  });
  // After tagging, so this hour's new topics count. Feeds the trend charts.
  await updateSendCounts(env.DB).catch((e) => console.error("updateSendCounts failed", (e as Error).message));
  await runTriage(env);
  // Emails ADMIN_EMAIL when AI spending nears its limit or deliveries fail.
  await checkAlerts(env).catch((e) => console.error("checkAlerts failed", (e as Error).message));
  if (cron !== WEEKLY_DIGEST_CRON) {
    const cfg = llmFromEnv(env);
    const steps = {
      tagAsks: () => tagAsks(env.DB, cfg),
      monthlyDraft: () => monthlyDraft(env, cfg),
      jumpAlerts: () => jumpAlerts(env),
    };
    for (const [step, run] of Object.entries(steps)) {
      try {
        await run();
      } catch {
        // Never forward a provider error that could contain letter text.
        const error = new Error(`${step} failed`);
        captureException(error, { tags: { source: "cron", step } });
        await recordError(env.DB, { source: "cron", name: error.name, message: error.message, stack: error.stack });
      }
    }
  }
  // Up to three topics an hour, each about once a day (about $0.03 each with search):
  // the ~33 policy areas plus active issues, roughly $1 to $2 a day.
  await refreshTopicBriefs(env.DB, { ...llmFromEnv(env), researchModel: env.OPENROUTER_RESEARCH_MODEL }).catch(() => undefined);
  if (cron === WEEKLY_DIGEST_CRON) await sendWeeklyDigest(env);
  // Recent bills on the legislator pages: each member about once a day. Last, because
  // Congress.gov can take minutes and nothing else should wait for it.
  await refreshBills(env).catch((e) => {
    captureException(e, { tags: { source: "cron", step: "memberBills" } });
    return recordError(env.DB, { source: "cron", name: (e as Error).name, message: `memberBills: ${(e as Error).message}`, stack: (e as Error).stack });
  });
}

/** Public letters are reviewed in the background, a batch at a time. */
export async function moderatePendingLetters(env: CronEnv, limit = 25) {
  const llm = llmFromEnv(env);
  if (!llm.apiKey) return;
  const pending = await env.DB.prepare(
    `SELECT batch_id, max(subject) AS subject, max(message_body) AS body, max(public_signature) AS signature FROM message_submissions
     WHERE is_public = 1 AND moderation_status = 'pending' GROUP BY batch_id LIMIT ?`,
  )
    .bind(limit)
    .all<{ batch_id: string; subject: string | null; body: string; signature: string | null }>();
  // Everything shown publicly is reviewed: the subject and the signature as well as the letter.
  for (const l of pending.results) {
    // Reviewed as shown (lib/letter.ts publicText): without the greeting or the full-name signature.
    const text = `Subject: ${l.subject ?? ""}\nSigned: ${l.signature ?? ""}\n\n${publicText(l.body)}`;
    await moderate(env.DB, llm, { type: "letter", id: l.batch_id, text }, "publish");
  }
}

function daysAgo(n: number) {
  return new Date(Date.now() - n * 86400_000).toISOString();
}

/** Feedback, errors and failing forms go to GitHub issues for the AI fixer. Each step fails on its own. */
export async function runTriage(env: CronEnv) {
  const production = /^https:\/\/(www\.)?democracy\.io\/?$/.test(env.SITE_URL ?? "");
  const gh = { token: env.TRIAGE_GITHUB_TOKEN, repo: env.TRIAGE_REPO, environment: production ? ("production" as const) : ("staging" as const) };
  const steps: Array<[string, () => Promise<unknown>]> = [
    ["triageFeedback", () => triageFeedback(env.DB, llmFromEnv(env), gh)],
    ["fileErrors", () => fileErrors(env.DB, gh)],
    [
      "checkFormHealth",
      async () => {
        const { index } = await getLegislatorData().catch(() => ({ index: null }));
        return checkFormHealth(env.DB, gh, {
          nameFor: (id) => {
            const l = index?.byBioguideId(id);
            return l ? `${l.chamber === "senate" ? "Sen." : "Rep."} ${l.firstName} ${l.lastName}` : id;
          },
        });
      },
    ],
    [
      "emailFixedReports",
      async () => {
        const email = env.EMAIL;
        if (!email || !env.SITE_URL) return;
        const r = await emailFixedReports(env.DB, gh, {
          buildCommits: (typeof __BUILD_COMMITS__ === "string" ? __BUILD_COMMITS__ : "").split(" ").filter(Boolean),
          siteUrl: env.SITE_URL,
          keySalt: env.IP_SALT,
          send: (m) => email.send({ ...m, from: senderAddress(env.EMAIL_FROM ?? "Democracy.io <hello@democracy.io>") }),
        });
        // One failure doesn't stop the rest; each is recorded (without addresses).
        if (r.errors.length) throw new Error(r.errors.join("; ").slice(0, 500));
        return r;
      },
    ],
  ];
  for (const [name, run] of steps) {
    try {
      await run();
    } catch (err) {
      captureException(err, { tags: { source: "cron", step: name } });
      await recordError(env.DB, { source: "cron", name: (err as Error).name, message: `${name}: ${(err as Error).message}`, stack: (err as Error).stack });
    }
  }
}

export async function sendWeeklyDigest(env: CronEnv) {
  if (!env.ADMIN_EMAIL || !env.EMAIL) return;
  const since = new Date(Date.now() - 7 * 86400_000).toISOString();
  const d = await reviewsSince(env.DB, since);
  const lines = [
    "Democracy.io moderation, last 7 days. Nothing here needs action unless something looks wrong.",
    "",
    ...d.counts.map((c) => `${c.item_type}: ${c.verdict} ${c.n}`),
    `User reports: ${d.reports}`,
    "",
    "Limited or blocked:",
    ...d.notApproved.map((b) => `- ${b.created_at.slice(0, 10)} ${b.item_type} ${b.item_id} (${b.trigger}): ${b.reason ?? ""}`),
    "",
    ...(await feedbackDigest(env.DB, since).catch(() => [])),
    await surveySummary(env.DB, { since }).then(surveyDigestLine, () => ""),
  ];
  await env.EMAIL.send({ to: env.ADMIN_EMAIL, from: senderAddress(env.EMAIL_FROM ?? "Democracy.io <hello@democracy.io>"), subject: "Democracy.io weekly digest: moderation and feedback", text: lines.join("\n") });
}
