// What /health reports to the uptime monitors (Sentry uptime checks, docs/production.md).
// The page only answers "ok" when the database answers and the relay that delivers to
// Senate and House forms is reachable, so a monitor notices more than "the Worker is up".

export interface HealthDeps {
  db: D1Database;
  relayUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface Health {
  status: "ok" | "degraded";
  database: "ok" | "down";
  relay: "ok" | "down" | "not configured";
}

export async function checkHealth({ db, relayUrl, fetchImpl = fetch, timeoutMs = 3000 }: HealthDeps): Promise<Health> {
  const database: Health["database"] = await db
    .prepare("SELECT 1 AS ok")
    .first<{ ok: number }>()
    .then((r): Health["database"] => (r?.ok === 1 ? "ok" : "down"))
    .catch((): Health["database"] => "down");
  const relay: Health["relay"] = !relayUrl
    ? "not configured"
    : await fetchImpl(`${relayUrl.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(timeoutMs) })
        .then((r): Health["relay"] => (r.ok ? "ok" : "down"))
        .catch((): Health["relay"] => "down");
  return { status: database === "ok" && relay !== "down" ? "ok" : "degraded", database, relay };
}
