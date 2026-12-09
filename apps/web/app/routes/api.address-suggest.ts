// Street address suggestions for the address forms, called as the person types.
// The Mapbox token stays on the server, and Mapbox never sees the visitor's IP.
import type { Route } from "./+types/api.address-suggest";
import { env } from "~/lib/config.server";
import { suggestAddresses, worthSuggesting } from "~/lib/address-suggest.server";
import { hit } from "~/lib/rate-limit.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";

const headers = { "Cache-Control": "private, no-store" };

export async function loader({ request }: Route.LoaderArgs) {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  if (!env.MAPBOX_ACCESS_TOKEN || !worthSuggesting(q)) return Response.json({ suggestions: [] }, { headers });
  // Generous: typing one address takes about ten requests, and offices or campuses share an IP.
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (ip && !(await hit(env.DB, `suggest:${ip}`, { limit: 400, windowSeconds: 3600 })).ok) {
    return Response.json({ suggestions: [] }, { status: 429, headers });
  }
  const cf = (request as Request & { cf?: { latitude?: string; longitude?: string } }).cf;
  const lat = Number(cf?.latitude);
  const lon = Number(cf?.longitude);
  const near = cf?.latitude && cf?.longitude && Number.isFinite(lat) && Number.isFinite(lon) ? { latitude: lat, longitude: lon } : undefined;
  try {
    const suggestions = await suggestAddresses(q, { baseUrl: env.MAPBOX_BASE_URL, token: env.MAPBOX_ACCESS_TOKEN }, { near });
    return Response.json({ suggestions }, { headers });
  } catch {
    // Suggestions are a convenience: on any failure the person just keeps typing.
    console.error("Mapbox address suggestions failed");
    return Response.json({ suggestions: [] }, { headers });
  }
}
