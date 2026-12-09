// Street address suggestions for the address forms, called as the person types.
// POST, so what people type never lands in request logs as a URL query. The
// Geoapify key stays on the server, and Geoapify never sees the visitor's IP.
import type { Route } from "./+types/api.address-suggest";
import { env } from "~/lib/config.server";
import { suggestAddresses, worthSuggesting } from "~/lib/address-suggest.server";
import { hit } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";

const headers = { "Cache-Control": "private, no-store" };

/** Site-wide ceiling on paid lookups, well above normal use (~2,000 a day). */
const GLOBAL_PER_HOUR = 3000;

export function loader() {
  return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
}

export async function action({ request }: Route.ActionArgs) {
  if (!env.GEOAPIFY_API_KEY) return Response.json({ enabled: false, suggestions: [] }, { headers });
  if (Number(request.headers.get("Content-Length") ?? 0) > 2000) return Response.json({ enabled: true, suggestions: [] }, { status: 413, headers });
  const body = (await request.json().catch(() => null)) as { q?: unknown } | null;
  const q = typeof body?.q === "string" ? body.q : "";
  if (!worthSuggesting(q)) return Response.json({ enabled: true, suggestions: [] }, { headers });
  // Every call costs a credit. Per IP it's generous: typing one address takes
  // about ten requests, and offices or campuses share an IP. Requests without
  // an IP share one small bucket, and a site-wide cap bounds the total.
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  const perIp = ip ? { key: `suggest:${ip}`, limit: 400 } : { key: "suggest:no-ip", limit: 100 };
  if (
    !(await hit(env.DB, perIp.key, { limit: perIp.limit, windowSeconds: 3600 })).ok ||
    !(await hit(env.DB, "suggest:all", { limit: GLOBAL_PER_HOUR, windowSeconds: 3600 })).ok
  ) {
    return Response.json({ enabled: true, suggestions: [] }, { status: 429, headers });
  }
  const cf = (request as Request & { cf?: { latitude?: string; longitude?: string } }).cf;
  const lat = Number(cf?.latitude);
  const lon = Number(cf?.longitude);
  const near = cf?.latitude && cf?.longitude && Number.isFinite(lat) && Number.isFinite(lon) ? { latitude: lat, longitude: lon } : undefined;
  try {
    const suggestions = await suggestAddresses(q, { baseUrl: env.GEOAPIFY_BASE_URL, apiKey: env.GEOAPIFY_API_KEY }, { near });
    return Response.json({ enabled: true, suggestions }, { headers });
  } catch {
    // Suggestions are a convenience: on any failure the person just keeps typing.
    console.error("Geoapify address suggestions failed");
    return Response.json({ enabled: true, suggestions: [] }, { headers });
  }
}
