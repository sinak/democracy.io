// What we know about a House district, for its member's page. Pure: the data is loaded
// by app/lib/district-map.server.ts and built by scripts/district-maps/.

export interface DistrictPlace {
  name: string;
  /** Only part of it is in this district. */
  part: boolean;
}

export interface District {
  places: DistrictPlace[];
  /** Counties (or parishes, boroughs) with a real share of the district's people, biggest first. */
  counties: DistrictPlace[];
  /** False when smaller ones are left out of `counties`. */
  allCounties: boolean;
  /** Path of the map image. */
  map: string;
}

/** What the data file holds for one district: names, with a trailing "*" for "only part of it". */
export interface RawDistrict {
  p: string[];
  c: string[];
  /** Some counties aren't in `c`. */
  more?: boolean;
}

const place = (s: string): DistrictPlace => (s.endsWith("*") ? { name: s.slice(0, -1), part: true } : { name: s, part: false });

export function mapPath(congress: number, state: string, district: number): string {
  return `/district-maps/${congress}/${state.toLowerCase()}-${district}.svg`;
}

export function districtFromRaw(raw: RawDistrict, congress: number, state: string, district: number): District {
  return { places: raw.p.map(place), counties: raw.c.map(place), allCounties: !raw.more, map: mapPath(congress, state, district) };
}

/** "Mission Viejo, Anaheim (part) and Corona" */
export function listPlaces(places: DistrictPlace[]): string {
  const names = places.map((p) => p.name + (p.part ? " (part)" : ""));
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
