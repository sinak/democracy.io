// Street address suggestions for the address forms, called as the person types.
// POST, so what people type never lands in request logs as a URL query. The
// HERE key stays on the server, and HERE never sees the visitor's IP.
import type { Route } from "./+types/api.address-suggest";
import { env } from "~/lib/config.server";
import { suggestAddresses, worthSuggesting } from "~/lib/address-suggest.server";
import { hit, hitMonthly } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";

const headers = { "Cache-Control": "private, no-store" };

/**
 * Paid lookups per calendar month (UTC), site-wide. Traffic is peaky, so this
 * bounds a spike's bill: once reached, the field is plain text until the 1st.
 * Change it with the ADDRESS_SUGGEST_MONTHLY_LIMIT variable.
 */
export const DEFAULT_MONTHLY_LIMIT = 100_000;

export function loader() {
  return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
}

export async function action({ request }: Route.ActionArgs) {
  if (!env.HERE_API_KEY) return Response.json({ enabled: false, suggestions: [] }, { headers });
  const monthlyLimit = Number(env.ADDRESS_SUGGEST_MONTHLY_LIMIT) > 0 ? Number(env.ADDRESS_SUGGEST_MONTHLY_LIMIT) : DEFAULT_MONTHLY_LIMIT;
  if (Number(request.headers.get("Content-Length") ?? 0) > 2000) return Response.json({ enabled: true, suggestions: [] }, { status: 413, headers });
  const body = (await request.json().catch(() => null)) as { q?: unknown } | null;
  const q = typeof body?.q === "string" ? body.q : "";
  if (!worthSuggesting(q)) return Response.json({ enabled: true, suggestions: [] }, { headers });
  // Every call costs a credit. Per IP it's generous: typing one address takes
  // about eight requests, and offices or campuses share an IP. Requests without
  // an IP share one small bucket.
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  const perIp = ip ? { key: `suggest:${ip}`, limit: 400 } : { key: "suggest:no-ip", limit: 100 };
  if (!(await hit(env.DB, perIp.key, { limit: perIp.limit, windowSeconds: 3600 })).ok) {
    return Response.json({ enabled: true, suggestions: [] }, { status: 429, headers });
  }
  // The monthly budget. "enabled: false" tells the page to stop asking, so the
  // field quietly becomes plain text.
  if (!(await hitMonthly(env.DB, "suggest:month", monthlyLimit)).ok) {
    return Response.json({ enabled: false, suggestions: [] }, { headers });
  }
  const cf = (request as Request & { cf?: { latitude?: string; longitude?: string } }).cf;
  const lat = Number(cf?.latitude);
  const lon = Number(cf?.longitude);
  const near = cf?.latitude && cf?.longitude && Number.isFinite(lat) && Number.isFinite(lon) ? { latitude: lat, longitude: lon } : undefined;
  try {
    const suggestions = await suggestAddresses(q, { baseUrl: env.HERE_BASE_URL, apiKey: env.HERE_API_KEY }, { near });
    return Response.json({ enabled: true, suggestions }, { headers });
  } catch {
    // Suggestions are a convenience: on any failure the person just keeps typing.
    console.error("HERE address suggestions failed");
    return Response.json({ enabled: true, suggestions: [] }, { headers });
  }
}
