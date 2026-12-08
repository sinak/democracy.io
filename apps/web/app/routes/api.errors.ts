// Browser errors, sent by the reporter in root.tsx with navigator.sendBeacon.
// Grouped by fingerprint in D1 with personal details stripped (feedback.server.ts).
import type { Route } from "./+types/api.errors";
import { env } from "~/lib/config.server";
import { isClientNoise, recordError } from "~/lib/feedback.server";
import { hit } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";

const MAX_BODY = 20_000;

export async function action({ request }: Route.ActionArgs) {
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY) return new Response(null, { status: 413 });
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  // Without an IP (shouldn't happen on Cloudflare), everyone shares one small allowance.
  if (!(await hit(env.DB, ip ? `errors:${ip}` : "errors:no-ip", { limit: ip ? 30 : 100, windowSeconds: 3600 })).ok) return new Response(null, { status: 429 });
  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY) return new Response(null, { status: 413 });
  let body: { name?: unknown; message?: unknown; stack?: unknown; route?: unknown } | null;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!body || typeof body !== "object") return new Response(null, { status: 400 });
  const message = typeof body.message === "string" ? body.message : "";
  const stack = typeof body.stack === "string" ? body.stack : null;
  if (!message || isClientNoise(message, stack)) return new Response(null, { status: 204 });
  await recordError(env.DB, {
    source: "client",
    name: typeof body.name === "string" ? body.name : null,
    message,
    stack,
    route: typeof body.route === "string" ? body.route : null,
    userAgent: request.headers.get("User-Agent"),
  });
  return new Response(null, { status: 204 });
}

export function loader() {
  return new Response("Method not allowed", { status: 405 });
}
