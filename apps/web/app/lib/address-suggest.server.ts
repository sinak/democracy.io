// Street address suggestions as the person types, from HERE's Autocomplete API
// (Geocoding and Search v7). HERE's terms don't require a HERE map or a credit in the list; our
// Terms and Privacy pages credit HERE and link its notices. Suggestions only fill the form: Smarty still verifies the
// address and finds the district on submit. Results aren't stored.
import type { AddressSuggestion } from "./constants";

export type { AddressSuggestion };

interface HereItem {
  resultType?: string;
  address?: {
    countryCode?: string;
    stateCode?: string;
    city?: string;
    district?: string;
    street?: string;
    postalCode?: string;
    houseNumber?: string;
  };
}

/** Only ask once the text looks like the start of a street address: a number, then at least three letters (each lookup costs). */
export function worthSuggesting(query: string): boolean {
  const q = query.trim();
  return q.length >= 5 && q.length <= 200 && /\d/.test(q) && /\p{L}{3}/u.test(q);
}

export function fromHere(item: HereItem): AddressSuggestion | null {
  const a = item.address ?? {};
  const number = (a.houseNumber ?? "").trim();
  const streetName = (a.street ?? "").trim();
  const zip = (a.postalCode ?? "").trim().slice(0, 5);
  const state = (a.stateCode ?? "").trim().toUpperCase();
  const city = (a.city ?? a.district ?? "").trim();
  if (a.countryCode && a.countryCode !== "USA") return null;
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
  const url = new URL("/v1/autocomplete", cfg.baseUrl ?? "https://autocomplete.search.hereapi.com");
  url.searchParams.set("q", query.trim().slice(0, 200));
  url.searchParams.set("in", "countryCode:USA");
  url.searchParams.set("types", "houseNumber");
  url.searchParams.set("lang", "en-US");
  url.searchParams.set("limit", "5");
  // Bias toward the visitor's rough area (Cloudflare's IP-based estimate,
  // rounded to about 10 km), so their IP address itself is never sent.
  if (opts.near) url.searchParams.set("at", `${opts.near.latitude.toFixed(1)},${opts.near.longitude.toFixed(1)}`);
  url.searchParams.set("apiKey", cfg.apiKey);
  const res = await (opts.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(4_000) });
  if (!res.ok) {
    // Status only: the URL carries the key and what the person typed.
    console.error(`HERE address suggestions failed with HTTP ${res.status}`);
    return [];
  }
  const body = (await res.json().catch(() => null)) as { items?: HereItem[] } | null;
  const out: AddressSuggestion[] = [];
  const seen = new Set<string>();
  for (const item of body?.items ?? []) {
    const s = fromHere(item);
    if (s && !seen.has(s.label)) {
      seen.add(s.label);
      out.push(s);
    }
  }
  return out;
}
