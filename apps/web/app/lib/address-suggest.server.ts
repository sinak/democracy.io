// Street address suggestions as the person types, from Geoapify's Address
// Autocomplete API (made for address fields, no map needed; attribution
// "Powered by Geoapify" is shown under the list). Suggestions only fill the
// form: Smarty still verifies the address and finds the district on submit.
import type { AddressSuggestion } from "./constants";

export type { AddressSuggestion };

interface GeoapifyResult {
  housenumber?: string;
  street?: string;
  city?: string;
  town?: string;
  village?: string;
  hamlet?: string;
  suburb?: string;
  state_code?: string;
  postcode?: string;
  country_code?: string;
}

/** Only ask once the text looks like the start of a street address: a number, then some letters. */
export function worthSuggesting(query: string): boolean {
  const q = query.trim();
  return q.length >= 4 && q.length <= 200 && /\d/.test(q) && /\p{L}{2}/u.test(q);
}

export function fromGeoapify(r: GeoapifyResult): AddressSuggestion | null {
  const number = (r.housenumber ?? "").trim();
  const streetName = (r.street ?? "").trim();
  const zip = (r.postcode ?? "").trim().slice(0, 5);
  const state = (r.state_code ?? "").trim().toUpperCase();
  const city = (r.city ?? r.town ?? r.village ?? r.hamlet ?? r.suburb ?? "").trim();
  if (r.country_code && r.country_code.toLowerCase() !== "us") return null;
  // House-level results only: a street or a city can't fill the form. House
  // numbers can have letters (Wisconsin's "W140N7200"), but always a digit.
  if (!/\d/.test(number) || !streetName || !/^\d{5}$/.test(zip)) return null;
  const street = `${number} ${streetName}`;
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
  cfg: { baseUrl?: string; apiKey?: string },
  opts: { near?: { latitude: number; longitude: number }; fetchImpl?: typeof fetch } = {},
): Promise<AddressSuggestion[]> {
  if (!cfg.apiKey || !worthSuggesting(query)) return [];
  const url = new URL("/v1/geocode/autocomplete", cfg.baseUrl ?? "https://api.geoapify.com");
  url.searchParams.set("text", query.trim().slice(0, 200));
  url.searchParams.set("filter", "countrycode:us");
  url.searchParams.set("format", "json");
  url.searchParams.set("lang", "en");
  // Ask for more than we show: streets and cities are dropped.
  url.searchParams.set("limit", "8");
  // Bias toward the visitor's rough area (Cloudflare's IP-based estimate,
  // rounded to about 10 km), so their IP address itself is never sent.
  if (opts.near) url.searchParams.set("bias", `proximity:${opts.near.longitude.toFixed(1)},${opts.near.latitude.toFixed(1)}`);
  url.searchParams.set("apiKey", cfg.apiKey);
  const res = await (opts.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(4_000) });
  if (!res.ok) {
    // Status only: the URL carries the key and what the person typed.
    console.error(`Geoapify address suggestions failed with HTTP ${res.status}`);
    return [];
  }
  const body = (await res.json().catch(() => null)) as { results?: GeoapifyResult[] } | null;
  const out: AddressSuggestion[] = [];
  const seen = new Set<string>();
  for (const r of body?.results ?? []) {
    const s = fromGeoapify(r);
    if (s && !seen.has(s.label)) {
      seen.add(s.label);
      out.push(s);
    }
    if (out.length === 5) break;
  }
  return out;
}
