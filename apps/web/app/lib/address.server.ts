// Address verification and congressional district lookup through Smarty
// (the US Street API returns the district in metadata.congressional_district).
import type { CanonicalAddress } from "@dio/core";
import { STANDALONE_UNITS, stateByCode, unitLine } from "@dio/core";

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
// Whole words only, looked up in a Map so "constructor" is just a word.
const DESIGNATORS = new Map(
  Object.entries({
    apt: "Apt", apartment: "Apt", unit: "Unit", ste: "Ste", suite: "Ste", fl: "Fl", floor: "Fl",
    rm: "Rm", room: "Rm", bldg: "Bldg", building: "Bldg", lot: "Lot", spc: "Spc", space: "Spc",
    trlr: "Trlr", trailer: "Trlr", dept: "Dept", ph: "Ph", penthouse: "Ph", rear: "Rear",
    frnt: "Frnt", front: "Frnt", lowr: "Lowr", lower: "Lowr", uppr: "Uppr", upper: "Uppr",
    bsmt: "Bsmt", basement: "Bsmt", side: "Side", ofc: "Ofc", office: "Ofc", lbby: "Lbby", lobby: "Lbby",
  }),
);
const BLANK = new Set(["none", "n/a", "na", "no", "-"]);
// "4B", "12", "2-A", "B": starts and ends with a letter or digit; a digit, or at most two letters.
const NUMBER = /^[\p{L}\p{N}](?:[\p{L}\p{N}\-/]{0,6}[\p{L}\p{N}])?$/u;
const isNumber = (n: string) => NUMBER.test(n) && (/\p{N}/u.test(n) || n.length <= 2);

/**
 * Reads what someone typed in the unit field: "Apt 4B", "apt. 4b", "Apt4B",
 * "Apt-4B", "Apt # 4B", "# 4B", "Suite 300.", "4B", "2nd Floor", "Unit PH",
 * "Bldg 2, Apt 4", "Rear". Returns "blank" for nothing (or "none", "n/a"),
 * null for anything that isn't clearly a unit.
 */
export function parseUnit(raw: string): { designator?: string; number?: string } | "blank" | null {
  let text = raw.trim().replace(/\s+/g, " ").replace(/[.,;]+$/, "");
  if (!text || BLANK.has(text.toLowerCase())) return "blank";
  if (text.length > 32) return null;
  const floor = /^(\d{1,3})(?:st|nd|rd|th) (?:fl|floor)$/i.exec(text);
  if (floor) return { designator: "Fl", number: floor[1] };
  text = text
    .replace(/#\s+/g, "#")
    // "Apt-4B", "Apt#4B", "Apt.4B", "Apt4B" → "Apt 4B" (only for real designators)
    .replace(/\b([A-Za-z]+)(?:[-#.]|(?=\d))(?=[\p{L}\p{N}#])/gu, (m, w: string) => (DESIGNATORS.has(w.toLowerCase()) ? `${w} ` : m));
  const parts: string[] = [];
  let needsNumber = false;
  let lastNumber: number | null = null;
  for (const token of text.split(/[\s,]+/).filter(Boolean)) {
    const word = token.startsWith("#") ? undefined : DESIGNATORS.get(token.replace(/\.$/, "").toLowerCase());
    if (word && !needsNumber) {
      parts.push(word);
      needsNumber = !STANDALONE_UNITS.has(word);
      continue;
    }
    // A number, or a word right after a designator ("Unit PH").
    const n = token.replace(/^#/, "").toUpperCase();
    if (!isNumber(n)) return null;
    // Two numbers in a row ("4 B", "No 4") aren't one unit.
    if (lastNumber !== null && lastNumber === parts.length - 1) return null;
    parts.push(n);
    lastNumber = parts.length - 1;
    needsNumber = false;
  }
  if (needsNumber || !parts.length) return null;
  if (lastNumber === null) return { designator: parts.join(" ") };
  // Stand-alone words after the number ("4 Rear") stay with the number.
  return { designator: parts.slice(0, lastNumber).join(" ") || undefined, number: parts.slice(lastNumber).join(" ") };
}

/** True when Smarty (or the person) already gave this address a unit. */
export function hasUnit(a: VerifiedAddress): boolean {
  return unitLine(a.components) !== undefined;
}

/**
 * Adds the apartment or suite from the write page. The address forms ask only
 * for street + ZIP: every unit at an address is in the same district (and the
 * same ZIP+4 is close enough for office forms), so there's no second Smarty
 * lookup. Returns the address unchanged for a blank field or one that already
 * has a unit, and null for text that isn't a unit.
 */
export function withUnit(a: VerifiedAddress, raw: string): VerifiedAddress | null {
  const unit = parseUnit(raw);
  if (unit === "blank" || hasUnit(a)) return a;
  if (!unit) return null;
  const components = { ...a.components, secondaryDesignator: unit.designator, secondaryNumber: unit.number };
  const [line1, ...rest] = a.address.split(", ");
  return { ...a, address: [`${line1} ${unitLine(components)}`, ...rest].join(", "), components };
}
