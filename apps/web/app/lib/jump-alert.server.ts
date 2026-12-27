import { productionSite, sendOnce, type AlertEnv } from "./alerts.server";
import { inRange, topicBreakdowns } from "./report-stats.server";
import { copySentence, copyShareText } from "./report-copy";
import { publish } from "./trend";

const week = 7 * 86400_000;

export async function jumpAlerts(env: AlertEnv, now = new Date()) {
  if (!productionSite(env) || !env.ADMIN_EMAIL || !env.EMAIL) return;
  const since = (weeks: number) => new Date(now.getTime() - weeks * week).toISOString();
  // Number the half-open windows oldest first. A missing week counts as
  // zero, so the median always has twelve observations.
  const { results } = await env.DB.prepare(`WITH batches AS (
    SELECT area, issue, submitted_at AS at FROM report_submissions
    WHERE ${inRange}
  ), topics AS (
    SELECT area AS id, at FROM batches UNION ALL SELECT issue, at FROM batches WHERE issue IS NOT NULL
  )
  SELECT i.slug, CAST((julianday(at)-julianday(?1))/7 AS INTEGER) AS w, count(*) AS n
  FROM topics JOIN issues i ON i.id=topics.id AND i.status='active'
  LEFT JOIN alert_log l ON l.key='jump-' || i.slug
  WHERE l.sent_at IS NULL OR l.sent_at <= ?3 GROUP BY i.slug, w`)
    .bind(since(13), since(0), since(1)).all<{ slug: string; w: number; n: number }>();
  const windows = new Map<string, number[]>();
  for (const { slug, w, n } of results) {
    const counts = windows.get(slug) ?? Array(13).fill(0);
    counts[w] = n;
    windows.set(slug, counts);
  }
  const spikes = new Map<string, number>();
  for (const [slug, counts] of windows) {
    const sorted = counts.slice(0, 12).sort((a, b) => a - b);
    const usual = (sorted[5] + sorted[6]) / 2;
    if (counts[12] >= 100 && counts[12] >= 3 * usual) spikes.set(slug, usual);
  }
  if (!spikes.size) return;
  // Read bodies for the copy test only when an alert is due.
  const { stats: { topics }, coverage } = await topicBreakdowns(env.DB, since(1), since(0));
  for (const topic of topics) {
    const usual = spikes.get(topic.slug);
    if (usual === undefined) continue;
    const { read, total } = coverage.get(topic.slug)!;
    const text = [
      `${topic.letters} letters over the last 7 days. Usual weekly count over the previous 12 weeks: ${publish(usual) ?? "under 5"}.`,
      ...(since(13) < "2026-12-11T17:28:00.000Z" ? [
        "Before December 11, 2026, we sorted letters by keyword. Better topic sorting alone could explain this jump.",
      ] : []),
      topic.copyShare === 0 ? copySentence(0) : `Shared text: ${topic.copyShare === null ? "can't tell" : copyShareText(topic.copyShare)}.`,
      ...(read < total ? [`Requests read for ${read} of ${total} letters so far.`] : []),
      ...topic.asks.slice(0,5).map(a => `${a.label} · ${a.letters}`),
      ...topic.states.slice(0,5).map(s => `${s.state} · ${s.letters}`),
      `${env.SITE_URL!.replace(/\/$/, "")}/topics/${topic.slug}`,
    ];
    await sendOnce(env, "jump-" + topic.slug, `More letters about ${topic.name} · ${topic.letters}`, text.join("\n"), 168, now.getTime());
  }
}
