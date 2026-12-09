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

// Units people type on the write page, written the way Smarty writes them.
// Whole words only, looked up with Map so "constructor" is just a word.
const DESIGNATORS = new Map(
  Object.entries({
    apt: "Apt", apartment: "Apt", unit: "Unit", ste: "Ste", suite: "Ste", fl: "Fl", floor: "Fl",
    rm: "Rm", room: "Rm", bldg: "Bldg", building: "Bldg", lot: "Lot", spc: "Spc", space: "Spc",
    trlr: "Trlr", trailer: "Trlr", dept: "Dept", ph: "Ph", penthouse: "Ph", rear: "Rear",
    frnt: "Frnt", front: "Frnt", lowr: "Lowr", lower: "Lowr", uppr: "Uppr", upper: "Uppr",
    bsmt: "Bsmt", basement: "Bsmt", side: "Side", ofc: "Ofc", office: "Ofc",
  }),
);
// These stand alone ("Rear"); the rest need a number after them ("Apt 4B").
const ALONE = new Set(["Ph", "Rear", "Frnt", "Lowr", "Uppr", "Bsmt", "Side", "Ofc"]);
const BLANK = new Set(["none", "n/a", "na", "no", "-"]);

/**
 * Reads what someone typed in the unit field: "Apt 4B", "apt. 4b", "Apt-4B",
 * "Suite 300.", "#4B", "4B", "Bldg 2, Apt 4", "Rear". Returns "blank" for
 * nothing (or "none", "n/a"), null for something that isn't a unit.
 */
export function parseUnit(raw: string): { designator?: string; number?: string } | "blank" | null {
  const text = raw.trim().replace(/\s+/g, " ").replace(/[.,]+$/, "");
  if (!text || BLANK.has(text.toLowerCase())) return "blank";
  if (text.length > 32) return null;
  // "Apt-4B", "Apt#4B", "Apt.4B" → "Apt 4B"
  const spaced = text.replace(/\b([A-Za-z]+)[-#.](?=[\p{L}\p{N}#])/gu, (m, w: string) => (DESIGNATORS.has(w.toLowerCase()) ? `${w} ` : m));
  const parts: string[] = [];
  let needsNumber = false;
  let lastNumber: number | null = null;
  for (const token of spaced.split(/[\s,]+/).filter(Boolean)) {
    const word = DESIGNATORS.get(token.replace(/\.$/, "").toLowerCase());
    if (word && !token.startsWith("#")) {
      if (needsNumber) return null;
      parts.push(word);
      needsNumber = !ALONE.has(word);
      continue;
    }
    const n = token.replace(/^#\s*/, "").toUpperCase();
    // A unit number has a digit ("4B", "12", "2-A"), or is a letter or two ("B").
    if (!/^[\p{L}\p{N}][\p{L}\p{N}\-/]{0,7}$/u.test(n) || !(/\p{N}/u.test(n) || n.length <= 2)) return null;
    parts.push(n);
    lastNumber = parts.length - 1;
    needsNumber = false;
  }
  if (needsNumber || !parts.length) return null;
  if (lastNumber === null) return { designator: parts.join(" ") };
  const designator = parts.slice(0, lastNumber).join(" ") || undefined;
  // Anything after the last number is a stand-alone word ("4 Rear"): keep it with the number.
  const number = parts.slice(lastNumber).join(" ");
  return { designator, number };
}

/** True when Smarty (or the person) already gave this address a unit, "Rear" included. */
export function hasUnit(a: VerifiedAddress): boolean {
  return Boolean(a.components.secondaryNumber || a.components.secondaryDesignator);
}

/**
 * Adds the apartment or suite from the write page (the address forms ask only
 * for street + ZIP: every unit at an address is in the same district, so there's
 * no second Smarty lookup). Returns the address unchanged for a blank field or
 * an address that already has a unit, and null for text that isn't a unit.
 */
export function withUnit(a: VerifiedAddress, raw: string): VerifiedAddress | null {
  const unit = parseUnit(raw);
  if (unit === "blank" || hasUnit(a)) return a;
  if (!unit) return null;
  const label = unit.number ? (unit.designator ? `${unit.designator} ${unit.number}` : `#${unit.number}`) : unit.designator!;
  const [line1, ...rest] = a.address.split(", ");
  return {
    ...a,
    // Units in one building can have their own ZIP+4: send only the 5-digit ZIP.
    address: [`${line1} ${label}`, ...rest].join(", ").replace(/(\d{5})-\d{4}\b/, "$1"),
    components: { ...a.components, secondaryDesignator: unit.designator, secondaryNumber: unit.number, plus4Code: undefined },
  };
}
