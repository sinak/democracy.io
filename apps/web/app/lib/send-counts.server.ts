// Daily counts of people writing (the send_counts rollup, migration 0007) and the queries
// behind the trend charts. Counts here are raw and can be below the public threshold:
// always pass them through buildTrends / risingTopics in ./trend before they reach a page.
import type { Issue } from "./issues.server";
import { addDays, type DayCount, type TopicDayCount } from "./trend";

/** Late deliveries and background topic tagging land in the last few weeks. */
const RECENT_DAYS = 21;
const END_OF_TIME = "9999-12-31";
/** Before democracy.io's first message, for a malformed oldest timestamp. */
const BEGINNING = "2014-01-01";

const DAY = "date(submitted_at)";
// Counted: delivered, or queued for delivery. Not: failed, or stuck at a captcha nobody solved.
const SENT = "lower(delivery_status) NOT IN ('error', 'captcha_needed')";

/** Recount the days from `from` up to (not including) `to`, both YYYY-MM-DD. */
function recount(db: D1Database, from: string, to = END_OF_TIME): D1PreparedStatement[] {
  // The string range uses the submitted_at index; the date() range keeps a row whose UTC
  // date falls outside it (a timestamp with an offset) from landing in another chunk's days.
  const where = `submitted_at >= ?1 AND submitted_at < ?2 AND ${DAY} >= ?1 AND ${DAY} < ?2 AND ${SENT}`;
  return [
    db.prepare("DELETE FROM send_counts WHERE scope IN ('issue', 'rep') AND day >= ?1 AND day < ?2").bind(from, to),
    db
      .prepare(
        `INSERT INTO send_counts (scope, key, day, people)
         SELECT 'issue', issue_id, ${DAY}, count(DISTINCT batch_id) FROM message_submissions
         WHERE ${where} AND issue_id IS NOT NULL
         GROUP BY issue_id, ${DAY}`,
      )
      .bind(from, to),
    db
      .prepare(
        `INSERT INTO send_counts (scope, key, day, people)
         SELECT 'rep', bioguide_id, ${DAY}, count(DISTINCT batch_id) FROM message_submissions
         WHERE ${where}
         GROUP BY bioguide_id, ${DAY}`,
      )
      .bind(from, to),
  ];
}

const today = (now: Date) => now.toISOString().slice(0, 10);

/** Recount the last few weeks. Cheap: runs every hour. */
export async function refreshRecentCounts(db: D1Database, now = new Date()) {
  await db.batch(recount(db, addDays(today(now), -RECENT_DAYS)));
}

/**
 * Recount everything, a year at a time so no single statement runs long. Picks up imported
 * history, and older messages whose topic changed since they were counted. Marked pending
 * until it finishes, so a failure part way is retried the next hour.
 */
export async function rebuildAllCounts(db: D1Database, now = new Date()) {
  await setRebuild(db, "pending");
  const first = await db.prepare("SELECT date(min(submitted_at)) AS d FROM message_submissions").first<{ d: string | null }>();
  const hasRows = await db.prepare("SELECT 1 FROM message_submissions LIMIT 1").first();
  const start = first?.d ?? (hasRows ? BEGINNING : addDays(today(now), 1));
  // Days counted earlier than any message left (say, deleted test rows) go too.
  await db.prepare("DELETE FROM send_counts WHERE scope IN ('issue', 'rep') AND day < ?").bind(start).run();
  for (let year = Number(start.slice(0, 4)); year <= now.getUTCFullYear(); year++) {
    const from = year === Number(start.slice(0, 4)) ? start : `${year}-01-01`;
    const to = year === now.getUTCFullYear() ? END_OF_TIME : `${year + 1}-01-01`;
    await db.batch(recount(db, from, to));
  }
  await setRebuild(db, "done " + now.toISOString());
}

function setRebuild(db: D1Database, value: string) {
  return db
    .prepare("INSERT INTO send_counts_meta (key, value) VALUES ('full_rebuild', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .bind(value)
    .run();
}

/**
 * The hourly job: a full rebuild once a day, on a new or emptied table, or to finish one
 * that failed part way; otherwise just the recent weeks.
 */
export async function updateSendCounts(db: D1Database, now = new Date()) {
  const [empty, state] = await Promise.all([
    db.prepare("SELECT 1 FROM send_counts LIMIT 1").first().then((r) => !r),
    db.prepare("SELECT value FROM send_counts_meta WHERE key = 'full_rebuild'").first<{ value: string }>(),
  ]);
  if (empty || state?.value === "pending" || now.getUTCHours() === 3) return rebuildAllCounts(db, now);
  return refreshRecentCounts(db, now);
}

// Where a stored issue_id counts, the same rule as the message_topics view: an active issue
// counts for itself, a merged one for what it merged into, a suggested or rejected one for
// its policy area. A policy area's page also counts every issue in the area.
const COUNTS_FOR_ISSUE = `CASE WHEN i.status = 'active' THEN i.id WHEN i.status = 'merged' THEN i.merged_into ELSE i.policy_area_id END`;
const COUNTS_FOR_AREA = `coalesce(i.policy_area_id, i.id)`;

/** Daily counts of people writing about a topic, oldest first. */
export async function topicDays(db: D1Database, issue: Pick<Issue, "id" | "kind">): Promise<DayCount[]> {
  const expr = issue.kind === "policy_area" ? COUNTS_FOR_AREA : COUNTS_FOR_ISSUE;
  const { results } = await db
    .prepare(
      `SELECT day, sum(people) AS people FROM send_counts
       WHERE scope = 'issue' AND key IN (SELECT i.id FROM issues i WHERE ${expr} = ?)
       GROUP BY day ORDER BY day`,
    )
    .bind(issue.id)
    .all<DayCount>();
  return results;
}

/** Daily counts of messages to one legislator, oldest first. */
export async function legislatorDays(db: D1Database, bioguideId: string): Promise<DayCount[]> {
  const { results } = await db
    .prepare("SELECT day, people FROM send_counts WHERE scope = 'rep' AND key = ? ORDER BY day")
    .bind(bioguideId)
    .all<DayCount>();
  return results;
}

/** Daily counts for every active topic since `from`, for "rising" topics. */
export async function activeTopicDays(db: D1Database, from: string): Promise<TopicDayCount[]> {
  const { results } = await db
    .prepare(
      `SELECT t.slug, t.name, sc.day, sum(sc.people) AS people
       FROM send_counts sc
       JOIN issues i ON i.id = sc.key
       JOIN issues t ON t.id = ${COUNTS_FOR_ISSUE}
       WHERE sc.scope = 'issue' AND sc.day >= ? AND t.status = 'active'
       GROUP BY t.id, sc.day`,
    )
    .bind(from)
    .all<TopicDayCount>();
  return results;
}
