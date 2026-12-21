import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { congressAt, US_STATES } from "@dio/core";
import { listPlaces, mapPath } from "../app/lib/district-map";
import { DISTRICTS, districtFor } from "../app/lib/district-map.server";
import { CENSUS_LAYERS } from "../app/lib/districts.server";

const PUBLIC = join(import.meta.dirname, "..", "public");

describe("district maps", () => {
  it("has maps for the Congress sitting now and the next one", () => {
    expect(DISTRICTS[congressAt(new Date())]).toBeDefined();
    // Fails about four months ahead, as a reminder: scripts/district-maps/README.md.
    const soon = congressAt(new Date(Date.now() + 120 * 86_400_000));
    expect(DISTRICTS[soon], `build district maps for the ${soon}th Congress`).toBeDefined();
  });

  it.each(Object.keys(DISTRICTS).map(Number))("covers all 435 seats and 6 delegates of the %ith, each with its map", (congress) => {
    const keys = Object.keys(DISTRICTS[congress]);
    expect(keys).toHaveLength(441);
    const files = new Set(readdirSync(join(PUBLIC, "district-maps", String(congress))));
    for (const key of keys) {
      const [state, n] = key.split("-");
      expect(US_STATES.some((s) => s.code === state), key).toBe(true);
      expect(files.has(`${state.toLowerCase()}-${n}.svg`), key).toBe(true);
    }
    expect(files.size).toBe(441);
  });

  it("is available for every Congress we look addresses up in", () => {
    expect(Object.keys(DISTRICTS)).toEqual(Object.keys(CENSUS_LAYERS));
  });

  it("uses the asked Congress's map: Mission Viejo is split only on the new one", () => {
    const before = districtFor(119, "CA", 40)!;
    const after = districtFor(120, "CA", 40)!;
    expect(before.places[0]).toEqual({ name: "Mission Viejo", part: false });
    expect(after.places).toContainEqual({ name: "Mission Viejo", part: true });
    expect(before.map).toBe("/district-maps/119/ca-40.svg");
    expect(after.map).toBe("/district-maps/120/ca-40.svg");
    expect(existsSync(join(PUBLIC, after.map))).toBe(true);
  });

  it("keeps Missouri's map: the 2025 redraw was blocked", () => {
    for (let n = 1; n <= 8; n++) expect(DISTRICTS[120][`MO-${n}`]).toEqual(DISTRICTS[119][`MO-${n}`]);
  });

  it("has none for senators or a Congress it doesn't know", () => {
    expect(districtFor(119, "CA", null)).toBeNull();
    expect(districtFor(140, "CA", 40)).toBeNull();
    expect(mapPath(119, "WY", 0)).toBe("/district-maps/119/wy-0.svg");
  });

  it("uses the names people use, and says when counties are left out", () => {
    for (const raw of Object.values(DISTRICTS).flatMap((d) => Object.values(d))) {
      for (const name of raw.p) expect(name).not.toMatch(/ city\*?$| County\*?$|[()/]/);
    }
    expect(districtFor(119, "IN", 7)!.places[0].name).toBe("Indianapolis");
    expect(districtFor(119, "WY", 0)!.allCounties).toBe(false);
    expect(districtFor(119, "DE", 0)!.allCounties).toBe(true);
    // Next to the separate city of Baltimore.
    expect(districtFor(119, "MD", 7)!.counties.map((c) => c.name)).toEqual(["Baltimore city", "Baltimore County"]);
  });

  it("lists places in words", () => {
    const p = (name: string, part = false) => ({ name, part });
    expect(listPlaces([])).toBe("");
    expect(listPlaces([p("Bronx", true)])).toBe("Bronx (part)");
    expect(listPlaces([p("Bronx", true), p("Queens")])).toBe("Bronx (part) and Queens");
    expect(listPlaces([p("A"), p("B"), p("C", true)])).toBe("A, B and C (part)");
  });
});
