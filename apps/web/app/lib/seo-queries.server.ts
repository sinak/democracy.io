// Aggregate, privacy-preserving queries for the public legislator pages.
// Only counts leave the database, and only when enough people are behind them.

/** A topic must have at least this many messages before it is shown publicly. */
export const MIN_TOPIC_COUNT = 5;

export interface TopicCount {
  topic: string;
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
      `SELECT topic, count(*) AS count FROM message_submissions
       WHERE bioguide_id = ? AND submitted_at >= ? AND topic IS NOT NULL AND trim(topic) <> ''
         AND lower(delivery_status) <> 'error'
       GROUP BY lower(trim(topic))
       HAVING count(*) >= ?
       ORDER BY count DESC, topic ASC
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
      `SELECT c.slug AS slug, c.title AS title, count(ms.id) AS count
       FROM campaigns c
       JOIN message_submissions ms ON (ms.campaign_uuid = c.id OR ms.campaign_tag = c.slug)
       WHERE c.status = 'published' AND ms.state_abbreviation = ? AND ms.submitted_at >= ?
       GROUP BY c.id
       ORDER BY count DESC
       LIMIT ?`,
    )
    .bind(state.toUpperCase(), since, limit)
    .all<ActiveCampaign>();
  return results;
}
