// Browser errors, sent by the reporter in root.tsx with navigator.sendBeacon.
// Grouped by fingerprint in D1 with personal details stripped (feedback.server.ts).
import type { Route } from "./+types/api.errors";
import { env } from "~/lib/config.server";
import { isClientNoise, recordError } from "~/lib/feedback.server";
import { hit } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";

export async function action({ request }: Route.ActionArgs) {
  const text = await request.text().catch(() => "");
  if (text.length > 20_000) return new Response(null, { status: 413 });
  let body: { name?: unknown; message?: unknown; stack?: unknown; route?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const message = typeof body.message === "string" ? body.message : "";
  const stack = typeof body.stack === "string" ? body.stack : null;
  if (!message || isClientNoise(message, stack)) return new Response(null, { status: 204 });
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (ip && !(await hit(env.DB, `errors:${ip}`, { limit: 30, windowSeconds: 3600 })).ok) return new Response(null, { status: 429 });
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
