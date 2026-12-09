import { describe, expect, it, vi } from "vitest";
import { fromGeoapify, suggestAddresses, worthSuggesting } from "../app/lib/address-suggest.server";

const result = (over: Record<string, unknown> = {}) => ({
  housenumber: "1600",
  street: "Pennsylvania Avenue Northwest",
  city: "Washington",
  state_code: "DC",
  postcode: "20500",
  country_code: "us",
  ...over,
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

describe("fromGeoapify", () => {
  it("splits a Geoapify address into the form's fields", () => {
    expect(fromGeoapify(result())).toEqual({
      street: "1600 Pennsylvania Avenue Northwest",
      city: "Washington",
      state: "DC",
      zip: "20500",
      label: "1600 Pennsylvania Avenue Northwest, Washington, DC 20500",
    });
  });

  it("drops streets, cities and non-US results, which can't fill the form", () => {
    expect(fromGeoapify(result({ housenumber: undefined }))).toBeNull();
    expect(fromGeoapify(result({ postcode: undefined }))).toBeNull();
    expect(fromGeoapify(result({ country_code: "ca" }))).toBeNull();
  });

  it("keeps house numbers with letters, like Wisconsin's grid addresses", () => {
    expect(fromGeoapify(result({ housenumber: "W140N7200", street: "Lilly Road", postcode: "53051" }))).toMatchObject({ street: "W140N7200 Lilly Road" });
  });

  it("uses the town or village when there's no city, and keeps only ZIP5", () => {
    expect(fromGeoapify(result({ city: undefined, village: "Hamlet", state_code: "ny", postcode: "11111-2222" }))).toMatchObject({
      city: "Hamlet",
      state: "NY",
      zip: "11111",
    });
    expect(fromGeoapify(result({ city: undefined }))).toMatchObject({ city: "", label: "1600 Pennsylvania Avenue Northwest, DC 20500" });
  });
});

describe("suggestAddresses", () => {
  it("asks Geoapify for US addresses near the visitor's rough area, without their IP", async () => {
    let requested: URL | undefined;
    const fetchImpl = (async (url: URL) => {
      requested = url;
      return Response.json({ results: [result(), result(), { street: "Pennsylvania Avenue", postcode: "20500" }] });
    }) as unknown as typeof fetch;
    const out = await suggestAddresses("1600 Penn", { apiKey: "key" }, { near: { latitude: 38.8977, longitude: -77.0365 }, fetchImpl });
    expect(requested?.pathname).toBe("/v1/geocode/autocomplete");
    expect(requested?.searchParams.get("text")).toBe("1600 Penn");
    expect(requested?.searchParams.get("filter")).toBe("countrycode:us");
    expect(requested?.searchParams.get("bias")).toBe("proximity:-77.0,38.9");
    // Duplicates and unusable results are dropped.
    expect(out).toHaveLength(1);
  });

  it("does nothing without a key or for text that isn't an address yet", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await suggestAddresses("1600 Penn", {}, { fetchImpl })).toEqual([]);
    expect(await suggestAddresses("16", { apiKey: "key" }, { fetchImpl })).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns nothing on a Geoapify error and logs only the status", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch;
    expect(await suggestAddresses("1600 Penn", { apiKey: "secret-key" }, { fetchImpl })).toEqual([]);
    expect(log).toHaveBeenCalledWith("Geoapify address suggestions failed with HTTP 401");
    expect(String(log.mock.calls)).not.toContain("secret-key");
    expect(String(log.mock.calls)).not.toContain("Penn");
    log.mockRestore();
  });
});
