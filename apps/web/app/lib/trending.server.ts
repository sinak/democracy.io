// Trending = most people writing in the last 7 days, above a minimum count, and only
// items the AI moderator approved (campaigns) or active topics.

export const TRENDING_DAYS = 7;
export const MIN_TRENDING_MESSAGES = 10;

export interface TrendingTopic {
  slug: string;
  name: string;
  count: number;
}

export async function trendingTopics(
  db: D1Database,
  { limit = 8, now = new Date(), min = MIN_TRENDING_MESSAGES }: { limit?: number; now?: Date; min?: number } = {},
): Promise<TrendingTopic[]> {
  const since = new Date(now.getTime() - TRENDING_DAYS * 86400_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT i.slug AS slug, i.name AS name, count(DISTINCT mt.batch_id) AS count
       FROM message_topics mt JOIN issues i ON i.id = mt.issue_id
       WHERE mt.submitted_at >= ? AND i.status = 'active'
       GROUP BY i.id
       HAVING count >= ?
       ORDER BY count DESC, i.name
       LIMIT ?`,
    )
    .bind(since, min, limit)
    .all<TrendingTopic>();
  return results;
}

export interface CampaignSummary {
  slug: string;
  title: string;
  summary: string | null;
  topic: string | null;
  count: number;
  organizer: string | null;
}

export async function trendingCampaigns(
  db: D1Database,
  { limit = 3, now = new Date(), min = MIN_TRENDING_MESSAGES }: { limit?: number; now?: Date; min?: number } = {},
): Promise<CampaignSummary[]> {
  const since = new Date(now.getTime() - TRENDING_DAYS * 86400_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT c.slug, c.title, c.summary, i.name AS topic, count(DISTINCT ms.batch_id) AS count,
              coalesce(c.organization_name, CASE WHEN (p.visibility = 'public' OR (p.visibility = 'selective' AND p.show_campaigns = 1)) AND p.moderation_status <> 'blocked' THEN p.display_name END) AS organizer
       FROM campaigns c
       JOIN message_submissions ms ON ms.campaign_id = c.id AND ms.submitted_at >= ? AND lower(ms.delivery_status) <> 'error'
       LEFT JOIN issues i ON i.id = c.issue_id
       LEFT JOIN profiles p ON p.user_id = c.organizer_user_id
       WHERE c.status = 'published' AND c.moderation_status = 'approved' AND (c.ends_at IS NULL OR c.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       GROUP BY c.id
       HAVING count(DISTINCT ms.batch_id) >= ?
       ORDER BY count DESC
       LIMIT ?`,
    )
    .bind(since, min, limit)
    .all<CampaignSummary>();
  return results;
}
