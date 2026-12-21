import { describe, expect, it, vi } from "vitest";
import { AddressError, fromSmarty, unitsAt, verifyAddress } from "../app/lib/address.server";

const cfg = { authId: "id", authToken: "token", census: false as const };
const input = { street: "1 Dr Carlton B Goodlett Pl", city: "San Francisco", zip: "94102" };

describe("verifyAddress", () => {
  it("doesn't ask Smarty for enhanced matching, which our plan rejects with 402", async () => {
    let requested: URL | undefined;
    const fetchImpl = (async (url: URL) => {
      requested = url;
      return new Response(
        JSON.stringify([
          {
            delivery_line_1: "1 Dr Carlton B Goodlett Pl",
            last_line: "San Francisco CA 94102-4603",
            components: { state_abbreviation: "CA", city_name: "San Francisco", zipcode: "94102" },
            metadata: { county_name: "San Francisco", congressional_district: "11" },
          },
        ]),
      );
    }) as unknown as typeof fetch;
    const found = await verifyAddress(input, cfg, fetchImpl);
    expect(requested?.searchParams.has("match")).toBe(false);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ state: "CA", district: "11" });
  });

  it("turns a Smarty error into an AddressError and logs only the status", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = (async () => new Response("Active subscription required", { status: 402 })) as unknown as typeof fetch;
    await expect(verifyAddress(input, cfg, fetchImpl)).rejects.toBeInstanceOf(AddressError);
    expect(log).toHaveBeenCalledWith("Smarty address lookup failed with HTTP 402");
    expect(String(log.mock.calls)).not.toContain("token");
    log.mockRestore();
  });
});

describe("unitsAt", () => {
  const md = { county_name: "X", congressional_district: "1" };
  it("knows a building with units from Smarty's delivery point check", () => {
    // Apartment building, no unit given.
    expect(unitsAt({ metadata: { ...md, record_type: "H" }, analysis: { dpv_match_code: "D", dpv_footnotes: "AAN1" } })).toBe(true);
    expect(unitsAt({ metadata: { ...md, record_type: "S" }, analysis: { dpv_match_code: "D" } })).toBe(true);
    // Unit given and confirmed: still a building with units.
    expect(unitsAt({ metadata: { ...md, record_type: "H" }, analysis: { dpv_match_code: "Y", dpv_footnotes: "AABB" } })).toBe(true);
  });
  it("knows a single home", () => {
    expect(unitsAt({ metadata: { ...md, record_type: "S" }, analysis: { dpv_match_code: "Y", dpv_footnotes: "AABB" } })).toBe(false);
  });
  it("can't tell without a delivery point match", () => {
    expect(unitsAt({ metadata: md })).toBeUndefined();
    expect(unitsAt({ metadata: md, analysis: { dpv_match_code: "N" } })).toBeUndefined();
  });
  it("keeps the answer on the verified address", () => {
    const a = fromSmarty({
      delivery_line_1: "12 Elm St",
      last_line: "Hilo HI 96720-1234",
      components: { state_abbreviation: "HI", zipcode: "96720" },
      metadata: { ...md, record_type: "S" },
      analysis: { dpv_match_code: "Y" },
    });
    expect(a?.units).toBe(false);
  });
});
