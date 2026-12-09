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

export async function action({ request }: Route.ActionArgs) {
  if (!env.GEOAPIFY_API_KEY) return Response.json({ enabled: false, suggestions: [] }, { headers });
  const body = (await request.json().catch(() => null)) as { q?: unknown } | null;
  const q = typeof body?.q === "string" ? body.q : "";
  if (!worthSuggesting(q)) return Response.json({ enabled: true, suggestions: [] }, { headers });
  // Every call costs a credit, so no rate-limit key means no call.
  // Generous: typing one address takes about ten requests, and offices or campuses share an IP.
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (!ip || !(await hit(env.DB, `suggest:${ip}`, { limit: 400, windowSeconds: 3600 })).ok) {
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
