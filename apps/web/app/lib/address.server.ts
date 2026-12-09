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

// Units people type on the write page, as Smarty writes their designators.
const DESIGNATORS: Record<string, string> = {
  apt: "Apt", apartment: "Apt", unit: "Unit", ste: "Ste", suite: "Ste", fl: "Fl", floor: "Fl",
  rm: "Rm", room: "Rm", bldg: "Bldg", building: "Bldg", lot: "Lot", spc: "Spc", space: "Spc",
  trlr: "Trlr", trailer: "Trlr", dept: "Dept", ph: "Ph", penthouse: "Ph",
};

/**
 * Adds an apartment or suite the person typed after verification (the address
 * forms ask only for street + ZIP: every unit at an address is in the same
 * district). "Apt 4B", "apt. 4b", "#4B", "4B" all work. The district never
 * changes, so there's no second Smarty lookup. Ignored if the verified address
 * already has a unit, or if the text isn't a plausible unit.
 */
export function withUnit(a: VerifiedAddress, raw: string): VerifiedAddress {
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text || text.length > 32 || a.components.secondaryNumber) return a;
  const m = /^([a-z]+)\.?\s*#?\s*(.+)$/i.exec(text);
  const designator = m ? DESIGNATORS[m[1].toLowerCase()] : undefined;
  // Upper case, as Smarty writes units ("4b" → "4B").
  const number = (designator ? m![2] : text.replace(/^#\s*/, "")).trim().toUpperCase();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} \-/]{0,15}$/u.test(number)) return a;
  const unit = designator ? `${designator} ${number}` : `#${number}`;
  const [line1, ...rest] = a.address.split(", ");
  return {
    ...a,
    address: [`${line1} ${unit}`, ...rest].join(", "),
    components: { ...a.components, secondaryDesignator: designator, secondaryNumber: number },
  };
}
