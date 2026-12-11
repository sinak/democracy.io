// The browser's Sentry reports (lib/diag-client.ts), cleaned again and passed
// on to Sentry without the visitor's IP address (lib/sentry-tunnel.server.ts).
import type { Route } from "./+types/api.diag";
import { env } from "~/lib/config.server";
import { hit } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";
import { forwardEnvelope, MAX_ENVELOPE_BYTES, readLimited } from "~/lib/sentry-tunnel.server";
import { sentryBrowserConfig } from "~/lib/sentry.server";

export async function action({ request }: Route.ActionArgs) {
  const config = sentryBrowserConfig(env);
  if (!config) return new Response(null, { status: 404 });
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_ENVELOPE_BYTES) return new Response(null, { status: 413 });
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (!(await hit(env.DB, ip ? `diag:${ip}` : "diag:no-ip", { limit: ip ? 60 : 200, windowSeconds: 3600 })).ok) {
    return new Response(null, { status: 429, headers: { "Retry-After": "3600" } });
  }
  // Counted as it's read: a body without Content-Length can't get past the limit either.
  const body = await readLimited(request.body, MAX_ENVELOPE_BYTES).catch(() => null);
  if (!body) return new Response(null, { status: 413 });
  const res = await forwardEnvelope(body, config.dsn);
  return new Response(null, { status: res.status, headers: res.headers });
}

export function loader() {
  return new Response("Method not allowed", { status: 405 });
}
