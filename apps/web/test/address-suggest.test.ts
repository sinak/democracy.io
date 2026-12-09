import { describe, expect, it, vi } from "vitest";
import { fromMapbox, suggestAddresses, worthSuggesting } from "../app/lib/address-suggest.server";

const feature = (over: Record<string, unknown> = {}) => ({
  properties: {
    name: "1600 Pennsylvania Avenue Northwest",
    context: {
      address: { name: "1600 Pennsylvania Avenue Northwest", address_number: "1600", street_name: "Pennsylvania Avenue Northwest" },
      postcode: { name: "20500" },
      place: { name: "Washington" },
      region: { region_code: "DC" },
    },
    ...over,
  },
});

describe("worthSuggesting", () => {
  it("waits for a house number and some letters", () => {
    expect(worthSuggesting("16")).toBe(false);
    expect(worthSuggesting("1600")).toBe(false);
    expect(worthSuggesting("Main Street")).toBe(false);
    expect(worthSuggesting("1600 P")).toBe(false);
    expect(worthSuggesting("1600 Pe")).toBe(true);
    expect(worthSuggesting("x".repeat(199) + "1")).toBe(true);
    expect(worthSuggesting("1 " + "x".repeat(250))).toBe(false);
  });
});

describe("fromMapbox", () => {
  it("splits a Mapbox address into the form's fields", () => {
    expect(fromMapbox(feature())).toEqual({
      street: "1600 Pennsylvania Avenue Northwest",
      city: "Washington",
      state: "DC",
      zip: "20500",
      label: "1600 Pennsylvania Avenue Northwest, Washington, DC 20500",
    });
  });

  it("drops results without a house number or 5-digit ZIP, which can't fill the form", () => {
    expect(fromMapbox(feature({ context: { address: { name: "Pennsylvania Avenue" }, postcode: { name: "20500" } } }))).toBeNull();
    expect(fromMapbox(feature({ context: { address: { name: "1 Main St" } } }))).toBeNull();
  });

  it("uses the locality when there's no city", () => {
    const f = feature({ context: { address: { name: "5 Elm St" }, postcode: { name: "11111" }, locality: { name: "Hamlet" }, region: { region_code: "ny" } } });
    expect(fromMapbox(f)).toMatchObject({ city: "Hamlet", state: "NY" });
  });
});

describe("suggestAddresses", () => {
  it("asks Mapbox for US street addresses near the visitor's rough area, without their IP", async () => {
    let requested: URL | undefined;
    const fetchImpl = (async (url: URL) => {
      requested = url;
      return Response.json({ features: [feature(), feature(), { properties: { name: "Washington" } }] });
    }) as unknown as typeof fetch;
    const out = await suggestAddresses("1600 Penn; NW", { token: "tok" }, { near: { latitude: 38.8977, longitude: -77.0365 }, fetchImpl });
    expect(requested?.pathname).toBe("/search/geocode/v6/forward");
    expect(requested?.searchParams.get("q")).toBe("1600 Penn  NW");
    expect(requested?.searchParams.get("country")).toBe("us");
    expect(requested?.searchParams.get("types")).toBe("address");
    expect(requested?.searchParams.get("proximity")).toBe("-77.04,38.90");
    expect(requested?.searchParams.has("permanent")).toBe(false);
    // Duplicates and unusable results are dropped.
    expect(out).toHaveLength(1);
  });

  it("does nothing without a token or for text that isn't an address yet", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await suggestAddresses("1600 Penn", {}, { fetchImpl })).toEqual([]);
    expect(await suggestAddresses("16", { token: "tok" }, { fetchImpl })).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns nothing on a Mapbox error and logs only the status", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch;
    expect(await suggestAddresses("1600 Penn", { token: "secret-tok" }, { fetchImpl })).toEqual([]);
    expect(log).toHaveBeenCalledWith("Mapbox address suggestions failed with HTTP 401");
    expect(String(log.mock.calls)).not.toContain("secret-tok");
    expect(String(log.mock.calls)).not.toContain("Penn");
    log.mockRestore();
  });
});
