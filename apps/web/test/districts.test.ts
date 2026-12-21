import { describe, expect, it, vi } from "vitest";
import { congressAt } from "@dio/core";
import { CENSUS_LAYERS, censusDistrict, censusLayer, districtFrom } from "../app/lib/districts.server";
import { onCurrentMap, verifyAddress } from "../app/lib/address.server";

// Some vintages leave out the CD119-style field, so the district is read from GEOID only.
const cd = (congress: number, state: string, value: string) => ({ [`${congress}th Congressional Districts`]: [{ GEOID: `${state}${value}`, STATE: state, BASENAME: value }] });

describe("CENSUS_LAYERS", () => {
  it("has a Census layer for the Congress sitting now and the next one", () => {
    const now = congressAt(new Date());
    expect(CENSUS_LAYERS[now]).toBeDefined();
    // Fails about four months ahead of the next Congress, as a reminder to add its layer.
    const soon = congressAt(new Date(Date.now() + 120 * 86_400_000));
    expect(CENSUS_LAYERS[soon], `add the ${soon}th Congress to CENSUS_LAYERS`).toBeDefined();
  });
});

describe("districtFrom", () => {
  it("reads the district for the Congress asked about", () => {
    expect(districtFrom({ ...cd(119, "26", "03"), ...cd(120, "26", "04") }, 119, "MI")).toBe("3");
    expect(districtFrom({ ...cd(119, "26", "03"), ...cd(120, "26", "04") }, 120, "MI")).toBe("4");
  });
  it("numbers at-large seats and delegates 0, like the legislator data", () => {
    expect(districtFrom(cd(119, "56", "00"), 119, "WY")).toBe("0");
    expect(districtFrom(cd(119, "11", "98"), 119, "DC")).toBe("0");
    expect(districtFrom(cd(119, "06", "22"), 119, "CA")).toBe("22");
  });
  it("ignores an answer for another state, another Congress or a missing district", () => {
    // A layer name the geocoder doesn't know is ignored with a 200, so its answer lacks the key.
    expect(districtFrom({ "2018 State Legislative Districts - Lower": [{ GEOID: "26003" }] }, 119, "MI")).toBeNull();
    expect(districtFrom(cd(119, "18", "03"), 119, "MI")).toBeNull();
    expect(districtFrom(cd(118, "26", "03"), 119, "MI")).toBeNull();
    expect(districtFrom(cd(119, "26", "ZZ"), 119, "MI")).toBeNull();
    expect(districtFrom({}, 119, "MI")).toBeNull();
    expect(districtFrom(undefined, 119, "MI")).toBeNull();
  });
});

describe("censusDistrict", () => {
  const query = { street: "6676 Lake Michigan Dr", city: "Allendale", state: "MI", zip: "49401", point: { lat: 42.97, lon: -85.95 } };

  it("asks for that Congress's layer by street address", async () => {
    const urls: URL[] = [];
    const fetchImpl = (async (url: URL) => {
      urls.push(url);
      return Response.json({ result: { addressMatches: [{ addressComponents: { zip: "49401" }, geographies: cd(119, "26", "03") }] } });
    }) as unknown as typeof fetch;
    expect(await censusDistrict(query, { congress: 119 }, fetchImpl)).toBe("3");
    expect(urls).toHaveLength(1);
    expect(urls[0].pathname).toBe("/geocoder/geographies/address");
    expect(urls[0].searchParams.get("vintage")).toBe(CENSUS_LAYERS[119].vintage);
    expect(urls[0].searchParams.get("layers")).toBe(CENSUS_LAYERS[119].layer);
    expect(urls[0].searchParams.get("street")).toBe("6676 Lake Michigan Dr");
  });

  it("uses the new Congress's layer once asked for it", async () => {
    let requested: URL | undefined;
    const fetchImpl = (async (url: URL) => {
      requested = url;
      return Response.json({ result: { addressMatches: [{ addressComponents: { zip: "49401" }, geographies: cd(120, "26", "03") }] } });
    }) as unknown as typeof fetch;
    expect(await censusDistrict(query, { congress: 120 }, fetchImpl)).toBe("3");
    expect(requested?.searchParams.get("vintage")).toBe(CENSUS_LAYERS[120].vintage);
  });

  it("keeps Missouri on the map its members were elected on", async () => {
    // The geocoder's 120th layer has a Missouri map that was never used in an election.
    const asked: string[] = [];
    const geographies = { ...cd(119, "29", "05"), ...cd(120, "29", "04") };
    const fetchImpl = (async (url: URL) => {
      const layer = url.searchParams.get("layers")!;
      asked.push(`${url.searchParams.get("vintage")} ${layer}`);
      const only = { [layer]: geographies[layer] };
      if (url.pathname.endsWith("/address")) return Response.json({ result: { addressMatches: [] } });
      return Response.json({ result: { geographies: only } });
    }) as unknown as typeof fetch;
    const kansasCity = { street: "414 E 12th St", city: "Kansas City", state: "MO", zip: "64106", point: { lat: 39.1, lon: -94.58 } };
    expect(await censusDistrict(kansasCity, { congress: 120 }, fetchImpl)).toBe("5");
    // Both lookups, by street and by point.
    expect(asked).toEqual(Array(2).fill(`${CENSUS_LAYERS[119].vintage} ${CENSUS_LAYERS[119].layer}`));
    // Only Missouri, and only for the 120th.
    expect(censusLayer(120, "TX")).toBe(CENSUS_LAYERS[120]);
    expect(censusLayer(121, "MO")).toBe(CENSUS_LAYERS[121]);
  });

  it("falls back to Smarty's point when the street doesn't match in that ZIP", async () => {
    const paths: string[] = [];
    const fetchImpl = (async (url: URL) => {
      paths.push(url.pathname);
      if (url.pathname.endsWith("/address")) {
        return Response.json({ result: { addressMatches: [{ addressComponents: { zip: "49504" }, geographies: cd(119, "26", "05") }] } });
      }
      expect(url.searchParams.get("x")).toBe("-85.95");
      expect(url.searchParams.get("y")).toBe("42.97");
      return Response.json({ result: { geographies: cd(119, "26", "03") } });
    }) as unknown as typeof fetch;
    expect(await censusDistrict(query, { congress: 119 }, fetchImpl)).toBe("3");
    expect(paths).toEqual(["/geocoder/geographies/address", "/geocoder/geographies/coordinates"]);
  });

  it("uses several street matches only when they agree", async () => {
    const both = (a: string, b: string) =>
      (async (url: URL) =>
        url.pathname.endsWith("/address")
          ? Response.json({ result: { addressMatches: [{ addressComponents: { zip: "49401" }, geographies: cd(119, "26", a) }, { addressComponents: { zip: "49401" }, geographies: cd(119, "26", b) }] } })
          : Response.json({ result: { geographies: cd(119, "26", "07") } })) as unknown as typeof fetch;
    expect(await censusDistrict(query, { congress: 119 }, both("03", "03"))).toBe("3");
    expect(await censusDistrict(query, { congress: 119 }, both("03", "04"))).toBe("7");
  });

  it("doesn't trust a point coarser than a ZIP+4", async () => {
    const fetchImpl = (async (url: URL) =>
      url.pathname.endsWith("/address") ? Response.json({ result: { addressMatches: [] } }) : Response.json({ result: { geographies: cd(119, "26", "03") } })) as unknown as typeof fetch;
    expect(await censusDistrict({ ...query, point: { ...query.point, precision: "Zip9" } }, { congress: 119 }, fetchImpl)).toBe("3");
    expect(await censusDistrict({ ...query, point: { ...query.point, precision: "Zip6" } }, { congress: 119 }, fetchImpl)).toBeNull();
  });

  it("never puts part of a broken answer in the error", async () => {
    const broken = (async () => new Response("6676 Lake Michigan Dr")) as unknown as typeof fetch;
    await expect(censusDistrict(query, { congress: 119 }, broken)).rejects.toThrow("Census geocoder's answer wasn't JSON");
  });

  it("returns null when neither lookup places the address, and throws when the geocoder is down", async () => {
    const empty = (async () => Response.json({ result: { addressMatches: [], geographies: {} } })) as unknown as typeof fetch;
    expect(await censusDistrict(query, { congress: 119 }, empty)).toBeNull();
    const down = (async () => new Response("busy", { status: 503 })) as unknown as typeof fetch;
    await expect(censusDistrict(query, { congress: 119 }, down)).rejects.toThrow("HTTP 503");
  });
});

describe("verifyAddress districts (triage #116)", () => {
  const smarty = [
    {
      delivery_line_1: "6676 Lake Michigan Dr",
      last_line: "Allendale MI 49401-9257",
      components: { primary_number: "6676", street_name: "Lake Michigan", street_suffix: "Dr", city_name: "Allendale", state_abbreviation: "MI", zipcode: "49401", plus4_code: "9257" },
      // Smarty answers with the district's number on the pre-2022 map.
      metadata: { county_name: "Ottawa", congressional_district: "02", latitude: 42.97, longitude: -85.95, precision: "Zip9" },
    },
  ];
  const cfg = { authId: "id", authToken: "token", census: { congress: 119 } };

  it("takes the district from the Census geocoder, not Smarty", async () => {
    const fetchImpl = (async (url: URL) =>
      url.hostname === "us-street.api.smarty.com"
        ? Response.json(smarty)
        : Response.json({ result: { addressMatches: [{ addressComponents: { zip: "49401" }, geographies: cd(119, "26", "03") }] } })) as unknown as typeof fetch;
    const [a] = await verifyAddress({ street: "6676 Lake Michigan Dr", zip: "49401" }, cfg, fetchImpl);
    expect(a).toMatchObject({ state: "MI", district: "3", congress: 119 });
    // Kept for looking the address up again under a new Congress.
    expect(a.point).toEqual({ lat: 42.97, lon: -85.95, precision: "Zip9" });
  });

  it("keeps Smarty's district when the geocoder is down, and logs no address", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = (async (url: URL) =>
      url.hostname === "us-street.api.smarty.com" ? Response.json(smarty) : new Response("busy", { status: 503 })) as unknown as typeof fetch;
    const [a] = await verifyAddress({ street: "6676 Lake Michigan Dr", zip: "49401" }, cfg, fetchImpl);
    expect(a.district).toBe("2");
    expect(a.congress).toBe(119);
    expect(String(log.mock.calls)).toContain("HTTP 503");
    expect(String(log.mock.calls)).not.toMatch(/Lake Michigan|49401|Allendale/);
    log.mockRestore();
  });

  it("can be turned off", async () => {
    const fetchImpl = vi.fn(async () => Response.json(smarty)) as unknown as typeof fetch;
    const [a] = await verifyAddress({ street: "6676 Lake Michigan Dr", zip: "49401" }, { ...cfg, census: false }, fetchImpl);
    expect(a.district).toBe("2");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("onCurrentMap (an address signed before a new Congress, used after)", () => {
  const signed = {
    address: "6676 Lake Michigan Dr, Allendale MI 49401-9257",
    state: "MI",
    district: "3",
    congress: 119,
    components: { primaryNumber: "6676", streetName: "Lake Michigan", streetSuffix: "Dr", cityName: "Allendale", stateAbbreviation: "MI", zipcode: "49401" },
  };
  const answer = (async (url: URL) => {
    expect(url.searchParams.get("street")).toBe("6676 Lake Michigan Dr");
    expect(url.searchParams.get("vintage")).toBe(CENSUS_LAYERS[120].vintage);
    return Response.json({ result: { addressMatches: [{ addressComponents: { zip: "49401" }, geographies: cd(120, "26", "04") }] } });
  }) as unknown as typeof fetch;

  it("looks the address up again on the new map", async () => {
    expect(await onCurrentMap(signed, { congress: 120 }, answer)).toEqual({ ...signed, district: "4", congress: 120 });
  });

  it("asks nothing when the map is the same, or the geocoder was off", async () => {
    const never = vi.fn() as unknown as typeof fetch;
    expect(await onCurrentMap(signed, { congress: 119 }, never)).toBe(signed);
    const noCongress = { ...signed, congress: undefined };
    expect(await onCurrentMap(noCongress, { congress: 120 }, never)).toBe(noCongress);
    expect(never).not.toHaveBeenCalled();
  });

  it("says the House district is unknown when the geocoder is down, and logs no address", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = (async () => new Response("busy", { status: 503 })) as unknown as typeof fetch;
    expect(await onCurrentMap(signed, { congress: 120 }, down)).toEqual({ ...signed, houseUnknown: true });
    // And finds out on a later try.
    expect(await onCurrentMap({ ...signed, houseUnknown: true }, { congress: 120 }, answer)).toEqual({ ...signed, district: "4", congress: 120 });
    // One seat for the whole state: the same number on any map.
    expect(await onCurrentMap({ ...signed, state: "WY", district: "0" }, { congress: 120 }, down)).toEqual({ ...signed, state: "WY", district: "0", congress: 120 });
    expect(String(log.mock.calls)).not.toMatch(/Lake Michigan|49401|Allendale/);
    log.mockRestore();
  });
});
