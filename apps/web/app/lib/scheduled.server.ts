// Cron jobs: cleanup of expired tokens and pending sends. Moderation's weekly
// digest is added by the moderation commit.
export async function runScheduledJobs(env: { DB: D1Database }, _cron: string): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sign_in_tokens WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM pending_sends WHERE expires_at < ? OR confirmed_at IS NOT NULL").bind(now),
  ]);
}
