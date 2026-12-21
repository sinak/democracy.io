// Each district's cities and counties, one file per Congress. Built by
// scripts/district-maps/ from Census boundaries, along with public/district-maps/.
import { districtFromRaw, type District, type RawDistrict } from "./district-map";
import c119 from "../data/districts-119.json";
import c120 from "../data/districts-120.json";

/** Add the next Congress before January 3 of each odd year (test/district-map.test.ts fails ahead of time). */
export const DISTRICTS: Record<number, Record<string, RawDistrict>> = { 119: c119, 120: c120 };

/**
 * A House district on the map of `congress`. Pass LegislatorIndex.congress, not today's:
 * after January 3 the site keeps the old members until the new ones are published, and
 * a district number only means something on its own Congress's map.
 */
export function districtFor(congress: number, state: string, district: number | null): District | null {
  if (district === null) return null;
  const raw = DISTRICTS[congress]?.[`${state}-${district}`];
  return raw ? districtFromRaw(raw, congress, state, district) : null;
}
