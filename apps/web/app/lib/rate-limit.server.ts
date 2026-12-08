// Fixed-window rate limits stored in D1. Keys should be hashes, never raw emails or IPs.
export async function hit(
  db: D1Database,
  key: string,
  { limit, windowSeconds, now = Date.now() }: { limit: number; windowSeconds: number; now?: number },
): Promise<{ ok: boolean; remaining: number }> {
  const windowStart = Math.floor(now / 1000 / windowSeconds) * windowSeconds;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(key, windowStart)
    .first<{ count: number }>();
  const count = row?.count ?? 1;
  return { ok: count <= limit, remaining: Math.max(0, limit - count) };
}

/** Removes windows older than a day. Called from the scheduled handler. */
export async function sweep(db: D1Database, now = Date.now()) {
  await db.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(Math.floor(now / 1000) - 86400).run();
}
