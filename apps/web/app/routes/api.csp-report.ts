// Content-Security-Policy violation reports (lib/csp.ts sends them here with report-uri).
// We keep only which directive blocked which host, grouped like other browser errors
// (feedback.server.ts), so a policy that's too strict shows up in /admin/feedback.
// Extensions and in-page tooling trip the policy all the time: those are dropped.
import type { Route } from "./+types/api.csp-report";
import { env } from "~/lib/config.server";
import { recordError } from "~/lib/feedback.server";
import { hit } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";
import { describeViolation } from "~/lib/csp";
import { readLimited } from "~/lib/sentry-tunnel.server";

const MAX_BODY = 10_000;

export async function action({ request }: Route.ActionArgs) {
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY) return new Response(null, { status: 413 });
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (!(await hit(env.DB, ip ? `csp:${ip}` : "csp:no-ip", { limit: ip ? 20 : 100, windowSeconds: 3600 })).ok) return new Response(null, { status: 204 });
  // Read at most MAX_BODY bytes, whatever Content-Length says.
  const bytes = await readLimited(request.body, MAX_BODY);
  if (!bytes) return new Response(null, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return new Response(null, { status: 400 });
  }
  const v = describeViolation((body as { "csp-report"?: unknown })?.["csp-report"], new URL(request.url).origin);
  if (v) {
    await recordError(env.DB, { source: "client", name: "CSPViolation", message: v.message, route: v.page, userAgent: request.headers.get("User-Agent") });
  }
  return new Response(null, { status: 204 });
}

export function loader() {
  return new Response("Method not allowed", { status: 405 });
}
