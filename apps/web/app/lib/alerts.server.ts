// Email alerts to ADMIN_EMAIL from the hourly job:
// - OpenRouter spending passed 80% of the key's limit (once per limit period)
// - deliveries are failing or stuck, or a route recovered (production only)
// Messages hold counts only, never names, addresses or message text.
import { noFormOffice, ownSenderOffice } from "@dio/core";
import { senderAddress } from "./email-address";
import { CANCELLED_PREFIX } from "./held-letters.server";
import { getLegislatorData } from "./legislators.server";
import { CATEGORY, TEST_SUBJECT } from "./send-health.server";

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
  routeMin: 3,
  routeHours: 4,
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
       FROM message_submissions WHERE submitted_at >= ? AND coalesce(delivery_error, '') NOT LIKE ?`,
    )
    .bind(since, since, stuckBefore, dayAgo, `${CANCELLED_PREFIX}%`)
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

// Long enough to stop an overlapping run. The weekly job runs 17 minutes before an hourly one.
const RECOVERY_GAP_HOURS = 0.25;

const ROUTES = { house: "House delivery via Phantom", senate: "Senate delivery via Phantom", sender: "Delivery through our sender" };
const EXCLUDED = new Set([
  "no_form", "no_form_definition", "captcha_retry", "captcha_required", "captcha_failed",
  "missing_fields", "missing_topic", "over_limit",
]);

interface Attempt {
  office: string;
  at: string;
  status: string;
  category: string;
  error: string | null;
}

function failureType({ category, error }: Attempt) {
  const code = error?.match(/^(Relay returned|Sender returned|HTTP|Form lookup returned) ([45]\d\d)\b/);
  if (code) {
    if (code[1] === "Sender returned") return `HTTP ${code[2]} from our sender`;
    // The relay answers 502 when it can't reach Phantom; Cloudflare answers 52x and 530 when it can't reach the relay.
    if (code[2] === "502" || /^5[23]/.test(code[2])) return `HTTP ${code[2]} from the relay`;
    return `HTTP ${code[2]} from Phantom`;
  }
  if (category === "submitted_unconfirmed") return "No confirmation";
  if (category === "relay") return "Could not reach the sending service";
  if (category === "form_fill") return "Could not fill out the office form";
  if (category === "bot_wall") return "The office blocked automated visits";
  if (category === "cwc_refused") return "Congress's message system refused the letters";
  return "Other delivery error";
}

function routeProblem(route: keyof typeof ROUTES, rows: Attempt[], windows: string[]) {
  for (const start of windows) {
    const recent = rows.filter(r => r.at >= start);
    if (recent.length < ALERT_RULES.routeMin) continue;
    if (recent.some(r => r.status === "success" || r.status === "queued_an")) return null;

    const offices = new Set(recent.map(r => r.office)).size;
    if (route !== "sender" && offices < 2) continue;
    const reasons = new Map<string, number>();
    for (const row of recent) {
      const reason = failureType(row);
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
    const errors = [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, n]) => `${reason} (${n})`);
    const when = start.slice(0, 16).replace("T", " ");
    const count = `${recent.length} of ${recent.length} letters to ${offices} office${offices === 1 ? "" : "s"}`;
    return { start, text: `Since ${when} UTC, ${count} failed or weren't confirmed, and some may still be retried.\n${errors.join("\n")}` };
  }
  return null;
}

async function routeAlert(env: AlertEnv, route: keyof typeof ROUTES, rows: Attempt[], windows: string[]): Promise<boolean> {
  const label = ROUTES[route];
  const key = `delivery-${route}`;
  const active = `${key}-since`;
  const problem = routeProblem(route, rows, windows);
  if (problem) {
    // An overlapping run may have just reported a recovery these rows are too old to show.
    const recovered = await env.DB.prepare("SELECT 1 FROM alert_log WHERE key = ? AND sent_at > ?")
      .bind(`${key}-recovered`, new Date(Date.now() - RECOVERY_GAP_HOURS * 3600_000).toISOString()).first();
    if (recovered) return false;
    // Only a letter written since the latest failures can show the route works again.
    // Move an alerted outage's start first, in case this email fails.
    const mark = () => env.DB.prepare(`INSERT INTO alert_log (key, sent_at) SELECT ?1, ?2
      WHERE EXISTS (SELECT 1 FROM alert_log WHERE key IN (?1, ?3)) ON CONFLICT(key) DO UPDATE SET sent_at = excluded.sent_at`)
      .bind(active, problem.start, key).run();
    await mark();
    if (!await sendOnce(env, key, `Democracy.io: ${label} is failing`, `${label}\n${problem.text}`, ALERT_RULES.repeatHours)) return false;
    await mark();
    return true;
  }

  const start = await env.DB.prepare("SELECT sent_at FROM alert_log WHERE key = ?").bind(active).first<string>("sent_at");
  if (!start || !rows.some(r => r.status === "success" && r.at >= start)) return false;
  if (!await sendOnce(env, `${key}-recovered`, `Democracy.io: ${label} is working again`, `${label} resumed. At least one letter got through.`, RECOVERY_GAP_HOURS)) return false;
  // Forget this outage, so a new one is reported at once.
  await env.DB.prepare("DELETE FROM alert_log WHERE key IN (?, ?)").bind(active, key).run();
  return true;
}

async function routeAlerts(env: AlertEnv) {
  const now = Date.now();
  const since = (hours: number) => new Date(now - hours * 3600_000).toISOString();
  const windows = Array.from({ length: ALERT_RULES.routeHours }, (_, i) => since(i + 1));
  // Retries keep the original submission time. Only the latest older success per office matters.
  // Use the time index so SQLite doesn't scan every success even with no active outage.
  const { results } = await env.DB.prepare(
    `SELECT bioguide_id AS office, submitted_at AS at, delivery_status AS status,
            CASE WHEN delivery_status IN ('success', 'queued_an') THEN 'none' ELSE ${CATEGORY} END AS category,
            substr(delivery_error, 1, 40) AS error
       FROM message_submissions INDEXED BY message_submissions_submitted_at_idx
      WHERE submitted_at BETWEEN ?1 AND ?2 AND ltrim(subject) NOT LIKE ?3
        AND delivery_uid IS NULL
        AND (delivery_status IN ('success', 'queued_an')
          OR (coalesce(delivery_error, '') NOT LIKE ?4 AND
             (delivery_status = 'error' OR (delivery_status = 'queued' AND delivery_error IS NOT NULL))))
      UNION ALL
     SELECT bioguide_id, max(submitted_at), 'success', 'none', NULL
       FROM message_submissions INDEXED BY message_submissions_submitted_at_idx
      WHERE submitted_at >= (SELECT min(sent_at) FROM alert_log WHERE key LIKE 'delivery-%-since')
        AND submitted_at < ?1 AND ltrim(subject) NOT LIKE ?3
        AND delivery_uid IS NULL AND delivery_status = 'success'
      GROUP BY bioguide_id`,
  ).bind(since(ALERT_RULES.routeHours), since(0), TEST_SUBJECT, `${CANCELLED_PREFIX}%`).all<Attempt>();
  if (!results.length) return false;
  const { index } = await getLegislatorData();
  const attempts: Record<keyof typeof ROUTES, Attempt[]> = { house: [], senate: [], sender: [] };
  for (const row of results) {
    if (noFormOffice(row.office) || EXCLUDED.has(row.category)) continue;
    if (row.status === "queued" && !/^(Relay|Sender) (returned|unreachable)\b/.test(row.error ?? "")) continue;
    const route = ownSenderOffice(row.office) ? "sender" : index.byBioguideId(row.office)?.chamber;
    // Our sender often can't tell. From Phantom it means a timeout or an odd answer, so a whole route of them is an outage.
    if (route === "sender" && row.category === "submitted_unconfirmed") continue;
    if (route) attempts[route].push(row);
  }

  let sent = false;
  const errors: unknown[] = [];
  for (const route of Object.keys(ROUTES) as (keyof typeof ROUTES)[]) {
    if (!attempts[route].length) continue;
    // One route's failed email mustn't hide another route's outage.
    if (await routeAlert(env, route, attempts[route], windows).catch(err => void errors.push(err))) sent = true;
  }
  if (errors.length) throw errors[0];
  return sent;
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
    if (await routeAlerts(env)) delivery = true;
  }
  return { spend, delivery };
}

export async function batchAlerts(env: AlertEnv, unavailable: boolean, now: number) {
  const { DB } = env;
  const since = "batch-lookups-since";
  if (unavailable) {
    await DB.prepare("INSERT OR IGNORE INTO alert_log (key, sent_at) VALUES (?, ?)").bind(since, new Date(now).toISOString()).run();
    const start = await DB.prepare("SELECT sent_at FROM alert_log WHERE key = ?").bind(since).first<string>("sent_at");
    if (start && Date.parse(start) <= now - 86400_000) {
      await sendOnce(env, "batch-lookups", "Democracy.io can't check batch deliveries",
        "Delivery lookups have been unavailable for 24 hours. We can't tell whether the letters arrived.", 24, now);
    }
  } else {
    await DB.prepare("DELETE FROM alert_log WHERE key = ?").bind(since).run();
  }

  const { results } = await DB.prepare(
    `SELECT bioguide_id, count(*) AS n FROM held_letters WHERE state IN ('offered', 'missing')
     GROUP BY bioguide_id ORDER BY n DESC`,
  ).all<{ bioguide_id: string; n: number }>();
  if (!results.length) return;
  const total = results.reduce((sum, row) => sum + row.n, 0);
  const summary = `${total} letter${total === 1 ? "" : "s"} to ${results.length} office${results.length === 1 ? "" : "s"} ${total === 1 ? "has" : "have"} no recorded delivery after 24 hours.`;
  await sendOnce(env, "batch-missing", "Democracy.io: unconfirmed batch deliveries",
    [summary, ...results.map(row => `${row.bioguide_id}: ${row.n}`)].join("\n"), 24, now);
}
