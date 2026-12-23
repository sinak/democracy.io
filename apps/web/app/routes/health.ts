// Health check for uptime monitoring: 200 when the database and the delivery relay answer, 503 when either doesn't.
import { env } from "~/lib/config.server";
import { cachedHealth } from "~/lib/health.server";

export async function loader() {
  const health = await cachedHealth({ db: env.DB, relayUrl: env.RELAY_URL, senderUrl: env.SENDER_URL });
  return Response.json(health, { status: health.status === "ok" ? 200 : 503, headers: { "cache-control": "no-store" } });
}
