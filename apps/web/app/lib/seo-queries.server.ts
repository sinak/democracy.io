// Aggregate, privacy-preserving queries for the public legislator pages.
// Only counts leave the database, and only when enough people are behind them.

/** A topic must have at least this many messages before it is shown publicly. */
export const MIN_TOPIC_COUNT = 5;

export interface TopicCount {
  topic: string;
  slug: string;
  count: number;
}

export async function topTopicsFor(
  db: D1Database,
  bioguideId: string,
  { days = 30, limit = 6, now = new Date() }: { days?: number; limit?: number; now?: Date } = {},
): Promise<TopicCount[]> {
  const since = new Date(now.getTime() - days * 86400_000).toISOString();
  const { results } = await db
    .prepare(
      // Our own topic names (the same ones as /topics), not each office's form codes.
      `SELECT i.name AS topic, i.slug, count(DISTINCT mt.batch_id) AS count
       FROM message_topics mt JOIN issues i ON i.id = mt.issue_id
       WHERE mt.bioguide_id = ? AND mt.submitted_at >= ? AND i.status = 'active'
       GROUP BY i.id
       HAVING count(DISTINCT mt.batch_id) >= ?
       ORDER BY count DESC, i.name ASC
       LIMIT ?`,
    )
    .bind(bioguideId, since, MIN_TOPIC_COUNT, limit)
    .all<TopicCount>();
  return results;
}

export interface ActiveCampaign {
  slug: string;
  title: string;
  count: number;
}

/** Published campaigns that people in this state wrote through recently. */
export async function activeCampaignsInState(
  db: D1Database,
  state: string,
  { days = 30, limit = 3, now = new Date() }: { days?: number; limit?: number; now?: Date } = {},
): Promise<ActiveCampaign[]> {
  const since = new Date(now.getTime() - days * 86400_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT c.slug AS slug, c.title AS title, count(DISTINCT ms.batch_id) AS count
       FROM campaigns c
       JOIN message_submissions ms ON ms.campaign_id = c.id
       WHERE c.status = 'published' AND c.moderation_status = 'approved' AND (c.ends_at IS NULL OR c.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AND lower(ms.delivery_status) <> 'error'
         AND ms.state_abbreviation = ? AND ms.submitted_at >= ?
       GROUP BY c.id
       ORDER BY count DESC
       LIMIT ?`,
    )
    .bind(state.toUpperCase(), since, limit)
    .all<ActiveCampaign>();
  return results;
}
