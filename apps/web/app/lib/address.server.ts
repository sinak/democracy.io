// Address verification and congressional district lookup through Smarty
// (the US Street API returns the district in metadata.congressional_district).
import type { CanonicalAddress } from "@dio/core";
import { stateByCode } from "@dio/core";

export interface VerifiedAddress extends CanonicalAddress {
  district: string;
  state: string;
}

interface SmartyCandidate {
  delivery_line_1?: string;
  delivery_line_2?: string;
  last_line?: string;
  components: Record<string, string | undefined>;
  metadata: { county_name?: string; congressional_district?: string };
}

export function fromSmarty(c: SmartyCandidate): VerifiedAddress | null {
  const comp = c.components;
  const state = comp.state_abbreviation;
  const rawDistrict = c.metadata?.congressional_district;
  if (!state || !rawDistrict) return null;
  return {
    address: [c.delivery_line_1, c.delivery_line_2, c.last_line].filter((s) => s && s.trim()).join(", "),
    county: c.metadata.county_name,
    district: rawDistrict === "AL" ? "0" : String(parseInt(rawDistrict, 10)),
    state,
    components: {
      primaryNumber: comp.primary_number,
      streetName: comp.street_name,
      streetPredirection: comp.street_predirection,
      streetPostdirection: comp.street_postdirection,
      streetSuffix: comp.street_suffix,
      secondaryDesignator: comp.secondary_designator,
      secondaryNumber: comp.secondary_number,
      cityName: comp.city_name,
      stateAbbreviation: state,
      stateName: stateByCode(state)?.name,
      zipcode: comp.zipcode,
      plus4Code: comp.plus4_code,
    },
  };
}

export class AddressError extends Error {}

export async function verifyAddress(
  input: { street: string; secondary?: string; city?: string; zip: string },
  cfg: { baseUrl?: string; authId?: string; authToken?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<VerifiedAddress[]> {
  if (!cfg.authId || !cfg.authToken) throw new AddressError("Address lookup is not configured.");
  const url = new URL("/street-address", cfg.baseUrl ?? "https://us-street.api.smarty.com");
  url.searchParams.set("auth-id", cfg.authId);
  url.searchParams.set("auth-token", cfg.authToken);
  url.searchParams.set("street", input.street);
  if (input.secondary) url.searchParams.set("secondary", input.secondary);
  if (input.city) url.searchParams.set("city", input.city);
  url.searchParams.set("zipcode", input.zip);
  url.searchParams.set("candidates", "5");
  // No match=enhanced: it needs a Smarty plan we don't have, and Smarty answers 402.
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    // Status only: the URL carries the credentials and the person's address.
    console.error(`Smarty address lookup failed with HTTP ${res.status}`);
    throw new AddressError(`Address lookup failed (${res.status}).`);
  }
  const data = (await res.json()) as SmartyCandidate[];
  return data.map(fromSmarty).filter((a): a is VerifiedAddress => a !== null);
}
