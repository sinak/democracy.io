// Congressional districts from the Census Bureau's geocoder.
//
// Smarty's metadata.congressional_district is mostly right but not always: some
// ZIP+4s still carry the district from the maps drawn after the 2010 census (in
// Allendale, Michigan it says MI-2, where the current map says MI-3; triage #116),
// and some ZIP+4s that cross a district line get one district for all of it. In a
// check of 208 addresses across every multi-seat state it was wrong for 6. So Smarty
// only checks and tidies the address, and the district comes from the Census
// geocoder, which has a layer for each Congress's maps. We ask for the layer of the
// Congress our member list is for (LegislatorIndex.congress), so new maps take over
// together with the new members, not before.

import { congressAt } from "@dio/core";

/**
 * The geocoder vintage that has each Congress's districts. The default "Current"
 * vintage moves to a new Congress's maps months before that Congress sits (it had
 * the 120th's in December 2026), so each one is named here. Layers are asked for by
 * name: their numbers differ between vintages, and the geocoder ignores a layer it
 * doesn't know and answers 200 without it. Add the next Congress before it starts;
 * the list is at https://geocoding.geo.census.gov/geocoder/vintages?benchmark=Public_AR_Current
 */
export const CENSUS_LAYERS: Record<number, { vintage: string; layer: string }> = {
  119: { vintage: "ACS2024_Current", layer: "119th Congressional Districts" },
  120: { vintage: "ACS2026_Current", layer: "120th Congressional Districts" },
};

/**
 * States where that layer is wrong, and the layer that has their real districts.
 * Missouri: the 120th's layer has the 2025 redraw, which the Supreme Court kept out of
 * the 2026 election (September 23, 2026), so its members were elected on the 119th's
 * map. Census corrected its boundary files but not the geocoder:
 * https://www.census.gov/programs-surveys/decennial-census/about/rdo/congressional-districts.html
 */
const STATE_LAYERS: Record<number, Record<string, { vintage: string; layer: string }>> = {
  120: { MO: CENSUS_LAYERS[119] },
};

/** The layer with the districts `state` elected its members from. */
export function censusLayer(congress: number, state: string): { vintage: string; layer: string } | undefined {
  return STATE_LAYERS[congress]?.[state.toUpperCase()] ?? CENSUS_LAYERS[congress];
}

const BENCHMARK = "Public_AR_Current";
const DEFAULT_BASE = "https://geocoding.geo.census.gov";
const TIMEOUT_MS = 4_000;

/** State FIPS codes, to make sure the geocoder answered for the state Smarty found. */
const STATE_FIPS: Record<string, string> = {
  AL: "01", AK: "02", AZ: "04", AR: "05", CA: "06", CO: "08", CT: "09", DE: "10", DC: "11", FL: "12",
  GA: "13", HI: "15", ID: "16", IL: "17", IN: "18", IA: "19", KS: "20", KY: "21", LA: "22", ME: "23",
  MD: "24", MA: "25", MI: "26", MN: "27", MS: "28", MO: "29", MT: "30", NE: "31", NV: "32", NH: "33",
  NJ: "34", NM: "35", NY: "36", NC: "37", ND: "38", OH: "39", OK: "40", OR: "41", PA: "42", RI: "44",
  SC: "45", SD: "46", TN: "47", TX: "48", UT: "49", VT: "50", VA: "51", WA: "53", WV: "54", WI: "55",
  WY: "56", AS: "60", GU: "66", MP: "69", PR: "72", VI: "78",
};

export interface DistrictPoint {
  lat: number;
  lon: number;
  precision?: string;
}

export interface DistrictQuery {
  /** Street line without the unit ("6676 Lake Michigan Dr"). */
  street?: string;
  city?: string;
  state: string;
  zip?: string;
  /**
   * Smarty's point for the address, for when the geocoder can't match the street.
   * Usually the middle of the ZIP+4, not the building, so it comes second.
   */
  point?: DistrictPoint;
}

export interface CensusConfig {
  baseUrl?: string;
  /** Whose map to use. Default: the Congress sitting today. */
  congress?: number;
}

type Geographies = Record<string, Array<Record<string, unknown>> | undefined>;

/**
 * Reads the district from one geocoder answer: "0" for an at-large seat (and for
 * DC and the territories, which the legislator data also numbers 0), the number
 * otherwise. Null when the answer has no district for `state`. Reads GEOID (state
 * FIPS + district), which every vintage has; some leave out the CD119-style field.
 */
export function districtFrom(geographies: Geographies | undefined, congress: number, state: string): string | null {
  const d = geographies?.[censusLayer(congress, state)?.layer ?? `${congress}th Congressional Districts`]?.[0];
  if (!d) return null;
  const geoid = String(d.GEOID ?? "");
  const fips = STATE_FIPS[state.toUpperCase()];
  if (!fips || !/^\d{4}$/.test(geoid) || geoid.slice(0, 2) !== fips) return null;
  const n = parseInt(geoid.slice(2), 10);
  // 00 is an at-large seat, 98 a delegate (DC, territories): both are district 0 for us.
  return n === 0 || n === 98 ? "0" : String(n);
}

/** Smarty points this close to the address are good enough to place it (a ZIP+4 or better). */
const CLOSE_PRECISION = new Set(["Rooftop", "Parcel", "Zip9", "Zip8"]);

async function ask(url: URL, fetchImpl: typeof fetch): Promise<Record<string, unknown> | null> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  // Status only: the URL carries the person's address.
  if (!res.ok) throw new Error(`Census geocoder answered HTTP ${res.status}`);
  // Fixed text: a parse error quotes the start of the answer, which can hold the address.
  const body = (await res.json().catch(() => {
    throw new Error("Census geocoder's answer wasn't JSON");
  })) as { result?: Record<string, unknown> };
  return body.result ?? null;
}

/**
 * The current district for an address: first by street address, then by Smarty's
 * point. Null when the geocoder can't place it; throws when it can't be reached.
 */
export async function censusDistrict(q: DistrictQuery, cfg: CensusConfig = {}, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const congress = cfg.congress ?? congressAt(new Date());
  const layer = censusLayer(congress, q.state);
  if (!layer) throw new Error(`No Census district layer configured for the ${congress}th Congress`);
  const base = (cfg.baseUrl ?? DEFAULT_BASE).replace(/\/$/, "");
  const common = (url: URL) => {
    url.searchParams.set("benchmark", BENCHMARK);
    url.searchParams.set("vintage", layer.vintage);
    url.searchParams.set("layers", layer.layer);
    url.searchParams.set("format", "json");
    return url;
  };

  if (q.street && q.zip) {
    const url = common(new URL(`${base}/geocoder/geographies/address`));
    url.searchParams.set("street", q.street);
    if (q.city) url.searchParams.set("city", q.city);
    url.searchParams.set("state", q.state);
    url.searchParams.set("zip", q.zip);
    const result = await ask(url, fetchImpl);
    const matches = (result?.addressMatches ?? []) as Array<{ geographies?: Geographies; addressComponents?: { zip?: string } }>;
    // Only matches in the same ZIP: a street the geocoder found somewhere else isn't this address.
    // Several can match ("1 N Campus Dr" and "1 S Campus Dr"): use them only if they agree.
    const found = new Set(
      matches
        .filter((m) => !m.addressComponents?.zip || m.addressComponents.zip === q.zip)
        .map((m) => districtFrom(m.geographies, congress, q.state)),
    );
    const [only] = found;
    if (found.size === 1 && only) return only;
  }

  const p = q.point;
  if (p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && (!p.precision || CLOSE_PRECISION.has(p.precision))) {
    const url = common(new URL(`${base}/geocoder/geographies/coordinates`));
    url.searchParams.set("x", String(p.lon));
    url.searchParams.set("y", String(p.lat));
    const result = await ask(url, fetchImpl);
    const d = districtFrom(result?.geographies as Geographies | undefined, congress, q.state);
    if (d) return d;
  }
  return null;
}
