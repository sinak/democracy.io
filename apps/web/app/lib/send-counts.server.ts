// Weekly counts of people writing (the send_counts rollup, migration 0007) and the
// queries behind the trend charts. Raw counts here can be below the public threshold:
// always pass them through buildTrend / risingTopics in ./trend before they reach a page.
import type { Issue } from "./issues.server";
import { addDays, mondayOf, type TopicWeekCount, type WeekCount } from "./trend";

/** Late deliveries and background topic tagging land in the last few weeks. */
const RECENT_WEEKS = 3;
const END_OF_TIME = "9999-12-31";

// Monday of the week that holds submitted_at, as YYYY-MM-DD. date() keeps the day when it
// already is a Sunday, so "weekday 0, -6 days" maps Monday..Sunday onto that Monday.
const WEEK = "date(submitted_at, 'weekday 0', '-6 days')";
const SENT = "lower(delivery_status) <> 'error'";

/** Recount the weeks starting on or after `from` and before `to` (both Mondays, YYYY-MM-DD). */
function recount(db: D1Database, from: string, to = END_OF_TIME): D1PreparedStatement[] {
  return [
    db.prepare("DELETE FROM send_counts WHERE week >= ?1 AND week < ?2").bind(from, to),
    db
      .prepare(
        `INSERT INTO send_counts (scope, key, week, people)
         SELECT 'issue', issue_id, ${WEEK}, count(DISTINCT batch_id) FROM message_submissions
         WHERE submitted_at >= ?1 AND submitted_at < ?2 AND issue_id IS NOT NULL AND ${SENT}
         GROUP BY issue_id, ${WEEK}`,
      )
      .bind(from, to),
    db
      .prepare(
        `INSERT INTO send_counts (scope, key, week, people)
         SELECT 'rep', bioguide_id, ${WEEK}, count(DISTINCT batch_id) FROM message_submissions
         WHERE submitted_at >= ?1 AND submitted_at < ?2 AND ${SENT}
         GROUP BY bioguide_id, ${WEEK}`,
      )
      .bind(from, to),
  ];
}

/** Recount the last few weeks. Cheap: runs every hour. */
export async function refreshRecentCounts(db: D1Database, now = new Date()) {
  const from = addDays(mondayOf(now), -7 * RECENT_WEEKS);
  await db.batch(recount(db, from));
}

/**
 * Recount everything, a year at a time so no single statement runs long. Picks up
 * imported history, and older messages whose topic changed since they were counted.
 */
export async function rebuildAllCounts(db: D1Database, now = new Date()) {
  const first = await db.prepare("SELECT min(submitted_at) AS t FROM message_submissions").first<{ t: string | null }>();
  const end = addDays(mondayOf(now), 7);
  // Weeks counted earlier than any message left (say, deleted test rows) go too.
  await db.prepare("DELETE FROM send_counts WHERE week < ?").bind(first?.t ? mondayOf(new Date(first.t)) : end).run();
  if (!first?.t) return;
  let from = mondayOf(new Date(first.t));
  while (from < end) {
    const to = addDays(from, 7 * 52) < end ? addDays(from, 7 * 52) : END_OF_TIME;
    await db.batch(recount(db, from, to));
    from = to;
  }
}

/**
 * The hourly job: rebuild everything once a day (and right away on a new or emptied
 * table), otherwise just the recent weeks.
 */
export async function updateSendCounts(db: D1Database, now = new Date()) {
  const empty = !(await db.prepare("SELECT 1 FROM send_counts LIMIT 1").first());
  if (empty || now.getUTCHours() === 3) return rebuildAllCounts(db, now);
  return refreshRecentCounts(db, now);
}

// Where a stored issue_id counts, the same rule as the message_topics view: an active issue
// counts for itself, a merged one for what it merged into, a suggested or rejected one for
// its policy area. A policy area's page also counts every issue in the area.
const COUNTS_FOR_ISSUE = `CASE WHEN i.status = 'active' THEN i.id WHEN i.status = 'merged' THEN i.merged_into ELSE i.policy_area_id END`;
const COUNTS_FOR_AREA = `coalesce(i.policy_area_id, i.id)`;

/** Weekly counts of people writing about a topic, oldest first. */
export async function topicWeeks(db: D1Database, issue: Pick<Issue, "id" | "kind">): Promise<WeekCount[]> {
  const expr = issue.kind === "policy_area" ? COUNTS_FOR_AREA : COUNTS_FOR_ISSUE;
  const { results } = await db
    .prepare(
      `SELECT week, sum(people) AS people FROM send_counts
       WHERE scope = 'issue' AND key IN (SELECT i.id FROM issues i WHERE ${expr} = ?)
       GROUP BY week ORDER BY week`,
    )
    .bind(issue.id)
    .all<WeekCount>();
  return results;
}

/** Weekly counts of people writing to one legislator, oldest first. */
export async function legislatorWeeks(db: D1Database, bioguideId: string): Promise<WeekCount[]> {
  const { results } = await db
    .prepare("SELECT week, people FROM send_counts WHERE scope = 'rep' AND key = ? ORDER BY week")
    .bind(bioguideId)
    .all<WeekCount>();
  return results;
}

/** Weekly counts for every active topic since `from` (a Monday), for "rising" topics. */
export async function activeTopicWeeks(db: D1Database, from: string): Promise<TopicWeekCount[]> {
  const { results } = await db
    .prepare(
      `SELECT t.slug, t.name, sc.week, sum(sc.people) AS people
       FROM send_counts sc
       JOIN issues i ON i.id = sc.key
       JOIN issues t ON t.id = ${COUNTS_FOR_ISSUE}
       WHERE sc.scope = 'issue' AND sc.week >= ? AND t.status = 'active'
       GROUP BY t.id, sc.week`,
    )
    .bind(from)
    .all<TopicWeekCount>();
  return results;
}
