// Cron jobs: hourly cleanup, moderation of pending public letters, tagging
// messages with specific issues, and
// the weekly moderation digest (Mondays 14:00 UTC).
import { llmFromEnv, moderate, reviewsSince } from "./moderation.server";
import { tagSpecificIssues } from "./issues.server";
import { refreshTopicBriefs } from "./news.server";

interface CronEnv {
  DB: D1Database;
  ADMIN_EMAIL?: string;
  EMAIL?: { send(m: { to: string; from: string; subject: string; text: string }): Promise<unknown> };
  EMAIL_FROM?: string;
  OPENROUTER_BASE_URL?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL?: string;
  OPENROUTER_STRONG_MODEL?: string;
  OPENROUTER_RESEARCH_MODEL?: string;
}

export async function runScheduledJobs(env: CronEnv, cron: string): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sign_in_tokens WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM pending_sends WHERE expires_at < ?").bind(now),
  ]);
  await moderatePendingLetters(env);
  await tagSpecificIssues(env.DB, llmFromEnv(env)).catch(() => undefined);
  // Two topics an hour (about $0.03 each with search), so up to 48 topics stay fresh daily.
  await refreshTopicBriefs(env.DB, { ...llmFromEnv(env), researchModel: env.OPENROUTER_RESEARCH_MODEL }).catch(() => undefined);
  if (cron === "0 14 * * 1") await sendWeeklyDigest(env);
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
    const text = `Subject: ${l.subject ?? ""}\nSigned: ${l.signature ?? ""}\n\n${l.body}`;
    await moderate(env.DB, llm, { type: "letter", id: l.batch_id, text }, "publish");
  }
}

export async function sendWeeklyDigest(env: CronEnv) {
  if (!env.ADMIN_EMAIL || !env.EMAIL) return;
  const since = new Date(Date.now() - 7 * 86400_000).toISOString();
  const d = await reviewsSince(env.DB, since);
  const lines = [
    "democracy.io moderation, last 7 days. Nothing here needs action unless something looks wrong.",
    "",
    ...d.counts.map((c) => `${c.item_type}: ${c.verdict} ${c.n}`),
    `User reports: ${d.reports}`,
    "",
    "Limited or blocked:",
    ...d.notApproved.map((b) => `- ${b.created_at.slice(0, 10)} ${b.item_type} ${b.item_id} (${b.trigger}): ${b.reason ?? ""}`),
  ];
  await env.EMAIL.send({ to: env.ADMIN_EMAIL, from: env.EMAIL_FROM ?? "democracy.io <hello@democracy.io>", subject: "democracy.io weekly moderation digest", text: lines.join("\n") });
}
