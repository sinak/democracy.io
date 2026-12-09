// Fixed-window rate limits stored in D1. Keys should be hashes, never raw emails or IPs.
export async function hit(
  db: D1Database,
  key: string,
  { limit, windowSeconds, now = Date.now(), amount = 1 }: { limit: number; windowSeconds: number; now?: number; amount?: number },
): Promise<{ ok: boolean; remaining: number }> {
  const windowStart = Math.floor(now / 1000 / windowSeconds) * windowSeconds;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, ?)
       ON CONFLICT (key, window_start) DO UPDATE SET count = count + excluded.count
       RETURNING count`,
    )
    .bind(key, windowStart, amount)
    .first<{ count: number }>();
  const count = row?.count ?? 1;
  return { ok: count <= limit, remaining: Math.max(0, limit - count) };
}

/** Removes windows older than a day. Called from the scheduled handler. */
export async function sweep(db: D1Database, now = Date.now()) {
  await db.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(Math.floor(now / 1000) - 86400).run();
}

/**
 * A counter for the current calendar month (UTC), for budgets like paid API
 * lookups. Stored in rate_limits with window_start at the end of the month,
 * so the daily sweep (which removes windows older than a day) keeps it until
 * the month is over.
 */
export async function hitMonthly(db: D1Database, key: string, limit: number, now = Date.now(), amount = 1) {
  const d = new Date(now);
  const endOfMonth = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return hit(db, key, { limit, windowSeconds: 1, now: endOfMonth, amount });
}
