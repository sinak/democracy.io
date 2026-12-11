// The browser's Sentry reports (lib/sentry-browser.ts), passed on to Sentry
// without the visitor's IP address (lib/sentry-tunnel.server.ts).
import type { Route } from "./+types/api.diag";
import { env } from "~/lib/config.server";
import { hit } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";
import { forwardEnvelope, MAX_ENVELOPE_BYTES } from "~/lib/sentry-tunnel.server";
import { sentryBrowserConfig } from "~/lib/sentry.server";

export async function action({ request }: Route.ActionArgs) {
  if (!sentryBrowserConfig()) return new Response(null, { status: 404 });
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_ENVELOPE_BYTES) return new Response(null, { status: 413 });
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (!(await hit(env.DB, ip ? `diag:${ip}` : "diag:no-ip", { limit: ip ? 60 : 200, windowSeconds: 3600 })).ok) return new Response(null, { status: 429 });
  const body = await request.arrayBuffer().catch(() => null);
  if (!body) return new Response(null, { status: 400 });
  return new Response(null, { status: await forwardEnvelope(body, env.SENTRY_DSN) });
}

export function loader() {
  return new Response("Method not allowed", { status: 405 });
}
