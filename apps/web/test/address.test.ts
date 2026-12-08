import { describe, expect, it, vi } from "vitest";
import { AddressError, verifyAddress } from "../app/lib/address.server";

const cfg = { authId: "id", authToken: "token" };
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
