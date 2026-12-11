// The browser's Sentry reports (lib/diag-client.ts), cleaned again and passed
// on to Sentry without the visitor's IP address (lib/sentry-tunnel.server.ts).
import type { Route } from "./+types/api.diag";
import { env } from "~/lib/config.server";
import { hit } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";
import { forwardEnvelope, MAX_ENVELOPE_BYTES, readLimited } from "~/lib/sentry-tunnel.server";
import { sentryBrowserConfig } from "~/lib/sentry.server";

// Per visitor, and for the whole site, so rotating addresses can't use up the Sentry quota.
const PER_IP_PER_HOUR = 60;
const SITE_PER_HOUR = 1000;

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const config = sentryBrowserConfig(env);
  if (!config) return new Response(null, { status: 404 });
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_ENVELOPE_BYTES) return new Response(null, { status: 413 });
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  const tooMany = new Response(null, { status: 429, headers: { "Retry-After": "3600" } });
  if (!(await hit(env.DB, ip ? `diag:${ip}` : "diag:no-ip", { limit: ip ? PER_IP_PER_HOUR : 200, windowSeconds: 3600 })).ok) return tooMany;
  // Counted as it's read: a body without Content-Length can't get past the limit either.
  const body = await readLimited(request.body, MAX_ENVELOPE_BYTES).catch(() => null);
  if (!body) return new Response(null, { status: 413 });
  // The site-wide limit counts only real error events, so junk posts can't use it up for everyone.
  const res = await forwardEnvelope(body, config, fetch, async () => (await hit(env.DB, "diag:all", { limit: SITE_PER_HOUR, windowSeconds: 3600 })).ok);
  return new Response(null, { status: res.status, headers: res.headers });
}

export function loader() {
  return new Response("Method not allowed", { status: 405 });
}
