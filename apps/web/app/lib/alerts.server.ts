// Email alerts to ADMIN_EMAIL from the hourly job:
// - OpenRouter spending passed 80% of the key's limit (once per limit period)
// - deliveries are failing or stuck (production only, at most every 6 hours)
// Messages hold counts only, never names, addresses or message text.
import { senderAddress } from "./email-address";

export interface AlertEnv {
  DB: D1Database;
  ADMIN_EMAIL?: string;
  EMAIL?: { send(m: { to: string; from: string | { name: string; email: string }; subject: string; text: string }): Promise<unknown> };
  EMAIL_FROM?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_BASE_URL?: string;
  SITE_URL?: string;
}

export const ALERT_RULES = {
  spendShare: 0.8,
  windowHours: 2,
  minAttempts: 5,
  failShare: 0.8,
  stuckAfterMinutes: 60,
  minStuck: 3,
  repeatHours: 6,
};

export interface DeliveryHealth {
  attempts: number;
  failures: number;
  stuck: number;
}

/** What, if anything, is wrong with deliveries right now. Pure, for tests. */
export function deliveryProblem(h: DeliveryHealth): string | null {
  const problems: string[] = [];
  if (h.attempts >= ALERT_RULES.minAttempts && h.failures / h.attempts >= ALERT_RULES.failShare) {
    problems.push(`${h.failures} of ${h.attempts} deliveries in the last ${ALERT_RULES.windowHours} hours failed.`);
  }
  if (h.stuck >= ALERT_RULES.minStuck) {
    problems.push(`${h.stuck} messages have waited in the delivery queue for over an hour. The relay or Phantom may be down.`);
  }
  return problems.length ? problems.join(" ") : null;
}

export async function deliveryHealth(db: D1Database, now = Date.now()): Promise<DeliveryHealth> {
  const since = new Date(now - ALERT_RULES.windowHours * 3600_000).toISOString();
  const stuckBefore = new Date(now - ALERT_RULES.stuckAfterMinutes * 60_000).toISOString();
  // Only the last day: older stuck messages were already reported and shouldn't alert forever.
  const dayAgo = new Date(now - 86400_000).toISOString();
  const r = await db
    .prepare(
      `SELECT
         sum(CASE WHEN submitted_at >= ? AND delivery_status IN ('success', 'queued_an', 'error') THEN 1 ELSE 0 END) AS attempts,
         sum(CASE WHEN submitted_at >= ? AND delivery_status = 'error' THEN 1 ELSE 0 END) AS failures,
         sum(CASE WHEN delivery_status = 'queued' AND submitted_at < ? THEN 1 ELSE 0 END) AS stuck
       FROM message_submissions WHERE submitted_at >= ?`,
    )
    .bind(since, since, stuckBefore, dayAgo)
    .first<{ attempts: number | null; failures: number | null; stuck: number | null }>();
  return { attempts: r?.attempts ?? 0, failures: r?.failures ?? 0, stuck: r?.stuck ?? 0 };
}

/** OpenRouter's own numbers for the key: dollars used in the current limit period, and the limit. */
export async function openRouterSpend(
  env: AlertEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<{ usage: number; limit: number; reset: string | null } | null> {
  if (!env.OPENROUTER_API_KEY) return null;
  const base = (env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1").replace(/\/$/, "");
  const res = await fetchImpl(`${base}/key`, {
    headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as {
    data?: { usage?: number; usage_daily?: number; usage_weekly?: number; usage_monthly?: number; limit?: number | null; limit_reset?: string | null };
  };
  const d = body.data;
  if (!d?.limit) return null;
  const byPeriod: Record<string, number | undefined> = { daily: d.usage_daily, weekly: d.usage_weekly, monthly: d.usage_monthly };
  const periodUsage = d.limit_reset ? byPeriod[d.limit_reset] : undefined;
  return { usage: periodUsage ?? d.usage ?? 0, limit: d.limit, reset: d.limit_reset ?? null };
}

export function productionSite(env: AlertEnv) {
  return /^https:\/\/(www\.)?democracy\.io\/?$/.test(env.SITE_URL ?? "");
}

export async function sendOnce(env: AlertEnv, key: string, subject: string, text: string, repeatAfterHours?: number, now = Date.now()): Promise<boolean> {
  if (!env.ADMIN_EMAIL || !env.EMAIL) return false;
  const at = new Date(now).toISOString();
  const before = repeatAfterHours === undefined ? null : new Date(now - repeatAfterHours * 3600_000).toISOString();
  // Claim before sending. Two overlapping cron invocations can't both win.
  const claim = await env.DB.prepare(`INSERT INTO alert_log (key, sent_at) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET sent_at = excluded.sent_at WHERE alert_log.sent_at <= ?`)
    .bind(key, at, before).run();
  if (!claim.meta.changes) return false;
  await env.EMAIL.send({
    to: env.ADMIN_EMAIL,
    from: senderAddress(env.EMAIL_FROM ?? "Democracy.io <hello@democracy.io>"),
    subject,
    text,
  }).catch(async (error) => {
    await env.DB.prepare("DELETE FROM alert_log WHERE key=? AND sent_at=?").bind(key, at).run();
    throw error;
  });
  return true;
}

function periodKey(reset: string | null, now = new Date()): string {
  const iso = now.toISOString();
  if (reset === "monthly") return iso.slice(0, 7);
  if (reset === "daily") return iso.slice(0, 10);
  if (reset === "weekly") return `${iso.slice(0, 4)}-w${Math.floor((now.getTime() / 86400_000 + 3) / 7)}`;
  return "total";
}

export async function checkAlerts(env: AlertEnv, fetchImpl: typeof fetch = fetch): Promise<{ spend: boolean; delivery: boolean }> {
  const site = env.SITE_URL ?? "";
  const production = productionSite(env);
  let spend = false;
  const s = await openRouterSpend(env, fetchImpl).catch(() => null);
  if (s && s.usage >= ALERT_RULES.spendShare * s.limit) {
    spend = await sendOnce(
      env,
      `openrouter-${site}-${periodKey(s.reset)}`,
      `Democracy.io: AI spending at ${Math.round((100 * s.usage) / s.limit)}% of its limit`,
      [
        `${site || "democracy.io"} has used $${s.usage.toFixed(2)} of its $${s.limit.toFixed(2)} OpenRouter limit${s.reset ? ` (resets ${s.reset})` : ""}.`,
        "When the limit is reached, AI help, topic suggestions and moderation switch off or fall back. Sending still works.",
        "Raise the limit at https://openrouter.ai/settings/keys if this is expected.",
      ].join("\n\n"),
    );
  }
  let delivery = false;
  // Staging can never deliver (its relay secret is deliberately wrong), so only production alerts.
  if (production) {
    const problem = deliveryProblem(await deliveryHealth(env.DB));
    if (problem) {
      delivery = await sendOnce(
        env,
        "delivery",
        "Democracy.io: messages to Congress are failing",
        [problem, `Which offices and why: ${site.replace(/\/$/, "")}/admin/sends?range=24h&tests=1`, "Relay check: https://relay.democracy.io/health"].join("\n\n"),
        ALERT_RULES.repeatHours,
      );
    }
  }
  return { spend, delivery };
}
