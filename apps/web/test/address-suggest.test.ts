import { describe, expect, it, vi } from "vitest";
import { fromHere, suggestAddresses, worthSuggesting } from "../app/lib/address-suggest.server";

const result = (over: Record<string, unknown> = {}) => ({
  resultType: "houseNumber",
  address: {
    houseNumber: "1600",
    street: "Pennsylvania Ave NW",
    city: "Washington",
    stateCode: "DC",
    postalCode: "20500",
    countryCode: "USA",
    ...over,
  },
});

describe("worthSuggesting", () => {
  it("waits for a house number and three letters, since each lookup costs a credit", () => {
    expect(worthSuggesting("16")).toBe(false);
    expect(worthSuggesting("1600")).toBe(false);
    expect(worthSuggesting("Main Street")).toBe(false);
    expect(worthSuggesting("1600 Pe")).toBe(false);
    expect(worthSuggesting("1600 Pen")).toBe(true);
    expect(worthSuggesting("x".repeat(199) + "1")).toBe(true);
    expect(worthSuggesting("1 " + "x".repeat(250))).toBe(false);
  });
});

describe("fromHere", () => {
  it("splits a HERE address into the form's fields", () => {
    expect(fromHere(result())).toEqual({
      street: "1600 Pennsylvania Ave NW",
      city: "Washington",
      state: "DC",
      zip: "20500",
      label: "1600 Pennsylvania Ave NW, Washington, DC 20500",
    });
  });

  it("drops streets, cities and non-US results, which can't fill the form", () => {
    expect(fromHere(result({ houseNumber: undefined }))).toBeNull();
    expect(fromHere(result({ postalCode: undefined }))).toBeNull();
    expect(fromHere(result({ countryCode: "CAN" }))).toBeNull();
  });

  it("keeps house numbers with letters, like Wisconsin's grid addresses", () => {
    expect(fromHere(result({ houseNumber: "W140N7200", street: "Lilly Rd", postalCode: "53051" }))).toMatchObject({ street: "W140N7200 Lilly Rd" });
  });

  it("uses the district when there's no city, and keeps only ZIP5", () => {
    expect(fromHere(result({ city: undefined, district: "Hamlet", stateCode: "ny", postalCode: "11111-2222" }))).toMatchObject({
      city: "Hamlet",
      state: "NY",
      zip: "11111",
    });
    expect(fromHere(result({ city: undefined }))).toMatchObject({ city: "", label: "1600 Pennsylvania Ave NW, DC 20500" });
  });
});

describe("suggestAddresses", () => {
  it("asks HERE for US addresses near the visitor's rough area, without their IP", async () => {
    let requested: URL | undefined;
    const fetchImpl = (async (url: URL) => {
      requested = url;
      return Response.json({ items: [result(), result(), { resultType: "street", address: { street: "Pennsylvania Ave", postalCode: "20500" } }] });
    }) as unknown as typeof fetch;
    const out = await suggestAddresses("1600 Penn", { apiKey: "key" }, { near: { latitude: 38.8977, longitude: -77.0365 }, fetchImpl });
    expect(requested?.pathname).toBe("/v1/autocomplete");
    expect(requested?.searchParams.get("q")).toBe("1600 Penn");
    expect(requested?.searchParams.get("in")).toBe("countryCode:USA");
    expect(requested?.searchParams.get("types")).toBe("houseNumber");
    expect(requested?.searchParams.get("at")).toBe("38.9,-77.0");
    // Duplicates and unusable results are dropped.
    expect(out).toHaveLength(1);
  });

  it("does nothing without a key or for text that isn't an address yet", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await suggestAddresses("1600 Penn", {}, { fetchImpl })).toEqual([]);
    expect(await suggestAddresses("16", { apiKey: "key" }, { fetchImpl })).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns nothing on a HERE error and logs only the status", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch;
    expect(await suggestAddresses("1600 Penn", { apiKey: "secret-key" }, { fetchImpl })).toEqual([]);
    expect(log).toHaveBeenCalledWith("HERE address suggestions failed with HTTP 401");
    expect(String(log.mock.calls)).not.toContain("secret-key");
    expect(String(log.mock.calls)).not.toContain("Penn");
    log.mockRestore();
  });
});
