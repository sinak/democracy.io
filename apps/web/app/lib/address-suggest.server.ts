// Street address suggestions as the person types, from Mapbox's Geocoding API (v6).
// Suggestions only fill the form: Smarty still verifies the address and finds
// the district when the form is sent. Mapbox's temporary geocoding results
// can't be cached or stored, and we do neither.
import type { AddressSuggestion } from "./constants";

export type { AddressSuggestion };

interface MapboxFeature {
  properties?: {
    name?: string;
    full_address?: string;
    feature_type?: string;
    context?: {
      address?: { name?: string; address_number?: string; street_name?: string };
      postcode?: { name?: string };
      place?: { name?: string };
      locality?: { name?: string };
      region?: { region_code?: string };
    };
  };
}

/** Only ask once the text looks like the start of a street address: a number, then some letters. */
export function worthSuggesting(query: string): boolean {
  const q = query.trim();
  return q.length >= 4 && q.length <= 200 && /\d/.test(q) && /\p{L}{2}/u.test(q);
}

export function fromMapbox(f: MapboxFeature): AddressSuggestion | null {
  const p = f.properties;
  const ctx = p?.context;
  const street = (ctx?.address?.name ?? p?.name ?? "").trim();
  const zip = (ctx?.postcode?.name ?? "").trim();
  const state = (ctx?.region?.region_code ?? "").trim().toUpperCase();
  // Some places have no "place" (city), only a locality.
  const city = (ctx?.place?.name ?? ctx?.locality?.name ?? "").trim();
  if (!street || !/^\d{5}$/.test(zip) || !/^\d/.test(street)) return null;
  return {
    street,
    city,
    state,
    zip,
    label: [street, [city, [state, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")].join(", "),
  };
}

export async function suggestAddresses(
  query: string,
  cfg: { baseUrl?: string; token?: string },
  opts: { near?: { latitude: number; longitude: number }; fetchImpl?: typeof fetch } = {},
): Promise<AddressSuggestion[]> {
  if (!cfg.token || !worthSuggesting(query)) return [];
  const url = new URL("/search/geocode/v6/forward", cfg.baseUrl ?? "https://api.mapbox.com");
  // Mapbox rejects semicolons and caps q at 256 characters.
  url.searchParams.set("q", query.replace(/;/g, " ").trim().slice(0, 256));
  url.searchParams.set("country", "us");
  url.searchParams.set("types", "address");
  url.searchParams.set("autocomplete", "true");
  url.searchParams.set("limit", "5");
  url.searchParams.set("language", "en");
  // Bias toward the visitor's rough area (Cloudflare's IP-based city estimate),
  // so their IP address itself never reaches Mapbox.
  if (opts.near) url.searchParams.set("proximity", `${opts.near.longitude.toFixed(2)},${opts.near.latitude.toFixed(2)}`);
  url.searchParams.set("access_token", cfg.token);
  const res = await (opts.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(4_000) });
  if (!res.ok) {
    // Status only: the URL carries the token and what the person typed.
    console.error(`Mapbox address suggestions failed with HTTP ${res.status}`);
    return [];
  }
  const body = (await res.json().catch(() => null)) as { features?: MapboxFeature[] } | null;
  const out: AddressSuggestion[] = [];
  const seen = new Set<string>();
  for (const f of body?.features ?? []) {
    const s = fromMapbox(f);
    if (s && !seen.has(s.label)) {
      seen.add(s.label);
      out.push(s);
    }
  }
  return out;
}
