// What /health reports to the uptime monitors (Sentry uptime checks, docs/production.md).
// The page only answers "ok" when the database answers and the relay that delivers to
// Senate and House forms is reachable, so a monitor notices more than "the Worker is up".
// The answer is reused for a few seconds, so a flood of requests can't become a flood of
// database queries and relay calls.

export interface HealthDeps {
  db: D1Database;
  relayUrl?: string;
  senderUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface Health {
  status: "ok" | "degraded";
  database: "ok" | "down";
  relay: "ok" | "down" | "not configured";
  sender: "ok" | "down" | "not configured";
}

export async function checkHealth({ db, relayUrl, senderUrl, fetchImpl = fetch, timeoutMs = 3000 }: HealthDeps): Promise<Health> {
  async function check(url?: string): Promise<Health["relay"]> {
    if (!url) return "not configured";
    try {
      const r = await fetchImpl(`${url.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(timeoutMs) });
      await r.body?.cancel().catch(() => undefined);
      return r.ok ? "ok" : "down";
    } catch {
      return "down";
    }
  }
  const [database, relay, sender] = await Promise.all([
    db
      .prepare("SELECT 1 AS ok")
      .first<{ ok: number }>()
      .then((r): Health["database"] => (r?.ok === 1 ? "ok" : "down"))
      .catch((): Health["database"] => "down"),
    check(relayUrl),
    check(senderUrl),
  ]);
  // The optional sender has a separate uptime check.
  return { status: database === "ok" && relay === "ok" ? "ok" : "degraded", database, relay, sender };
}

/** How long one answer is reused, per Worker instance. Monitors check every minute or so. */
export const HEALTH_TTL_MS = 10_000;

let last: { at: number; health: Promise<Health> } | null = null;

/** checkHealth, shared by every request in the same instance for HEALTH_TTL_MS. */
export function cachedHealth(deps: HealthDeps, now = Date.now()): Promise<Health> {
  if (!last || now - last.at > HEALTH_TTL_MS) last = { at: now, health: checkHealth(deps) };
  return last.health;
}

export function resetHealthCache() {
  last = null;
}
