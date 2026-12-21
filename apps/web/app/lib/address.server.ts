// Address verification through Smarty, with the congressional district from the
// Census geocoder (districts.server.ts). Smarty's own metadata.congressional_district
// is sometimes on the old maps, so it's only a fallback for when the geocoder is down.
import type { CanonicalAddress } from "@dio/core";
import { congressAt, stateByCode, unitLine } from "@dio/core";
import { censusDistrict, type CensusConfig, type DistrictPoint } from "./districts.server";

export interface VerifiedAddress extends CanonicalAddress {
  district: string;
  state: string;
  /**
   * Whether the Postal Service knows more than one unit at this address: true for an
   * apartment building or office block, false for a single home or business, unset
   * when Smarty couldn't tell (or the address was signed before we kept this).
   */
  units?: boolean;
  /**
   * The Congress whose members `district` picks from. Set on every address looked up now;
   * unset only when the geocoder is switched off.
   */
  congress?: number;
  /**
   * True when we couldn't find out which House district this is in, and `district` would
   * be a guess: legislatorsFor leaves the House member out, and the pages say why.
   */
  houseUnknown?: boolean;
  /** Smarty's point, kept because the geocoder can't match every street and a new Congress means looking again. */
  point?: DistrictPoint;
}

interface SmartyCandidate {
  delivery_line_1?: string;
  delivery_line_2?: string;
  last_line?: string;
  components: Record<string, string | undefined>;
  metadata: { county_name?: string; congressional_district?: string; record_type?: string; latitude?: number; longitude?: number; precision?: string };
  analysis?: { dpv_match_code?: string; dpv_footnotes?: string };
}

/**
 * Reads the Postal Service's answer to "does this address have units?" from Smarty:
 * a match that needs a unit and didn't get one (DPV "D", footnote N1) or a highrise
 * record ("H") has units; a full match on any other record is a single delivery point.
 */
export function unitsAt(c: Pick<SmartyCandidate, "metadata" | "analysis">): boolean | undefined {
  const dpv = c.analysis?.dpv_match_code;
  if (dpv === "D" || /N1/.test(c.analysis?.dpv_footnotes ?? "") || c.metadata?.record_type === "H") return true;
  if (dpv === "Y") return false;
  return undefined;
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
    units: unitsAt(c),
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
  cfg: { baseUrl?: string; authId?: string; authToken?: string; census?: CensusConfig | false | Promise<CensusConfig> },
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
  const found = data.map((c) => ({ c, a: fromSmarty(c) })).filter((x): x is { c: SmartyCandidate; a: VerifiedAddress } => x.a !== null);
  const census = await cfg.census;
  if (census === false) return found.map((x) => x.a);
  return Promise.all(found.map(({ c, a }) => withCurrentDistrict(c, a, census || {}, fetchImpl)));
}

/** The street line the Census geocoder matches best: no unit, no PO box. */
function streetLine({ components: k }: VerifiedAddress): string | undefined {
  if (!k.primaryNumber || !k.streetName) return undefined;
  return [k.primaryNumber, k.streetPredirection, k.streetName, k.streetSuffix, k.streetPostdirection].filter(Boolean).join(" ");
}

/** Looks a verified address up on one Congress's map. Null when the geocoder can't place it; throws when it's down. */
async function onMap(a: VerifiedAddress, congress: number, census: CensusConfig, fetchImpl: typeof fetch): Promise<VerifiedAddress | null> {
  const query = { street: streetLine(a), city: a.components.cityName, state: a.state, zip: a.components.zipcode, point: a.point };
  const district = await censusDistrict(query, { ...census, congress }, fetchImpl);
  return district === null ? null : { ...a, district, congress, houseUnknown: undefined };
}

/**
 * Moves an address looked up earlier (a signed link lasts hours, a prepared message
 * a day) onto the map of the Congress the member list is for now, so a district
 * number from the old map never picks a member from the new one. Unchanged, with no
 * lookup, except in the hours around a new Congress. If the geocoder can't answer, the
 * House district is unknown until a later call finds it.
 */
export async function onCurrentMap(a: VerifiedAddress, census: CensusConfig & { congress: number }, fetchImpl: typeof fetch = fetch): Promise<VerifiedAddress> {
  if (!a.houseUnknown && (!a.congress || a.congress === census.congress)) return a;
  const moved = await onMap(a, census.congress, census, fetchImpl).catch(() => null);
  if (moved) return moved;
  console.error(`Couldn't move an address in ${a.state} to the ${census.congress}th Congress's map`);
  return a.district === AT_LARGE ? { ...a, congress: census.congress } : { ...a, houseUnknown: true };
}

/** A whole state's (or DC's) one seat: no map to be wrong about. */
const AT_LARGE = "0";

/** How long after a new Congress starts Smarty may still answer from the last one's map. */
const SMARTY_LAG_DAYS = 90;

/**
 * Replaces Smarty's district with the Census geocoder's. Keeps Smarty's when the
 * geocoder can't place the address or can't be reached, so people can still
 * write, and logs it (without the address) so a lasting outage shows up. But early
 * in a Congress, Smarty's number may come from the old map and pick a stranger from
 * the new members, so then the House district is unknown.
 */
async function withCurrentDistrict(c: SmartyCandidate, found: VerifiedAddress, census: CensusConfig, fetchImpl: typeof fetch): Promise<VerifiedAddress> {
  const lat = c.metadata?.latitude;
  const lon = c.metadata?.longitude;
  const a = {
    ...found,
    // Smarty's district, if we end up keeping it, is still used with this Congress's members.
    congress: census.congress ?? congressAt(new Date()),
    point: typeof lat === "number" && typeof lon === "number" ? { lat, lon, precision: c.metadata.precision } : undefined,
  };
  let why: string;
  try {
    const placed = await onMap(a, a.congress, census, fetchImpl);
    if (placed) return placed;
    why = `Census geocoder couldn't place an address in ${a.state}`;
  } catch (err) {
    why = `Census district lookup failed (${err instanceof Error ? err.message : "unknown error"})`;
  }
  if (a.district !== AT_LARGE && a.congress > congressAt(new Date(Date.now() - SMARTY_LAG_DAYS * 86_400_000))) {
    console.error(`${why}; left the House district unknown`);
    return { ...a, houseUnknown: true };
  }
  console.error(`${why}; kept Smarty's district`);
  return a;
}

/**
 * Tidies the unit typed on the write page. Never rejects: it only goes on the
 * return address, and carriers read "Apt 4B", "apt 4b" and "#4B" the same.
 * Returns undefined for nothing, "none", "n/a" or "-"; "#4B" for a bare number.
 */
export function tidyUnit(raw: string): string | undefined {
  // Cut early, so the clean-up below only ever sees a short string.
  let text = raw.slice(0, 200).replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().replace(/\s+/g, " ");
  // Office forms limit the street line: keep 40 characters, cut at a space.
  if (text.length > 40) {
    const cut = text.slice(0, 41);
    text = /\s/.test(cut) ? cut.replace(/\s+\S*$/, "") : cut.slice(0, 40);
  }
  text = text.replace(/\p{Cs}/gu, "").replace(/[\s.,;:]+$/, "").trim();
  if (!text || /^(none|n\/?a|no|-+|#+)$/i.test(text)) return undefined;
  // A bare number gets a "#" ("4b" → "#4B", "12A"); "Apt4B" and "2nd" are left as typed.
  const bare = text.replace(/^#\s*/, "");
  if (/^[\p{L}\p{N}-]{1,8}$/u.test(bare) && /\p{N}/u.test(bare) && !/\p{L}{2}/u.test(bare)) return `#${bare.toUpperCase()}`;
  return text;
}

/** True when Smarty (or the person) already gave this address a unit. */
export function hasUnit(a: VerifiedAddress): boolean {
  return unitLine(a.components) !== undefined;
}

/**
 * Adds the apartment or suite from the write page. The address forms ask only
 * for street + ZIP: every unit at an address is in the same district (and the
 * same ZIP+4 is close enough for office forms), so there's no second Smarty
 * lookup. Unchanged for a blank field or an address that already has a unit.
 */
export function withUnit(a: VerifiedAddress, raw: string): VerifiedAddress {
  const unit = tidyUnit(raw);
  if (!unit || hasUnit(a)) return a;
  const [line1, ...rest] = a.address.split(", ");
  return { ...a, address: [`${line1} ${unit}`, ...rest].join(", "), components: { ...a.components, secondaryText: unit } };
}
