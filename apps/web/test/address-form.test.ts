import { describe, expect, it } from "vitest";
import { readAddressForm } from "../app/lib/address-form.server";
import { verifyAddress } from "../app/lib/address.server";
import { normalizeZip, ZIP_PATTERN } from "../app/lib/constants";
import { joinPastedLines, onlyAddsUnit } from "../app/components/street-address-field";

function form(fields: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

describe("normalizeZip", () => {
  it("accepts stray spaces and ZIP+4 with or without the dash", () => {
    expect(normalizeZip(" 20500 ")).toBe("20500");
    expect(normalizeZip("20500-0003")).toBe("20500-0003");
    expect(normalizeZip("205000003")).toBe("20500-0003");
    expect(normalizeZip("2050")).toBeNull();
    expect(normalizeZip("20500-03")).toBeNull();
  });

  it("matches what the field's pattern lets through", () => {
    const re = new RegExp(`^(?:${ZIP_PATTERN})$`);
    for (const z of ["20500", "20500 ", " 20500-0003", "205000003"]) {
      expect(re.test(z)).toBe(true);
      expect(normalizeZip(z)).not.toBeNull();
    }
    expect(re.test("2050")).toBe(false);
    // A pasted non-breaking space must not block the form.
    expect(re.test("20500\u00a0")).toBe(true);
    expect(normalizeZip("20500\u00a0")).toBe("20500");
  });
});

describe("readAddressForm", () => {
  it("needs only a street and ZIP; a picked city is optional", () => {
    expect(readAddressForm(form({ street: "1600 Pennsylvania Ave", zip: "20500 " })).lookup).toEqual({
      street: "1600 Pennsylvania Ave",
      city: undefined,
      zip: "20500",
    });
    expect(readAddressForm(form({ street: "350 5th Ave Ste 300", city: "New York", zip: "10118" })).lookup).toEqual({
      street: "350 5th Ave Ste 300",
      city: "New York",
      zip: "10118",
    });
  });

  it("refuses a missing street or a bad ZIP but keeps what was typed", () => {
    const r = readAddressForm(form({ street: "1600 Pennsylvania Ave", zip: "205" }));
    expect(r.lookup).toBeNull();
    expect(r.values).toEqual({ street: "1600 Pennsylvania Ave", city: "", zip: "205" });
    expect(readAddressForm(form({ zip: "20500" })).lookup).toBeNull();
  });
});

describe("verifyAddress with a unit", () => {
  it("sends the unit to Smarty as secondary, and no city unless one was picked", async () => {
    let requested: URL | undefined;
    const fetchImpl = (async (url: URL) => {
      requested = url;
      return new Response("[]");
    }) as unknown as typeof fetch;
    await verifyAddress({ street: "350 5th Ave", secondary: "Ste 300", zip: "10118" }, { authId: "id", authToken: "t", census: false }, fetchImpl);
    expect(requested?.searchParams.get("secondary")).toBe("Ste 300");
    expect(requested?.searchParams.has("city")).toBe(false);
  });
});

describe("onlyAddsUnit (what may follow a picked street and keep its city)", () => {
  it("keeps the pick for a unit, or one being typed", () => {
    for (const rest of ["", " Apt 4", " apt", " Ap", " #4B", ", Ste 300", " Unit", " Fl 2"]) expect(onlyAddsUnit(rest)).toBe(true);
  });
  it("drops it when the street itself changes", () => {
    for (const rest of ["reet", " NW", " N", " Main", " 4", " Apt 4 Rear X"]) expect(onlyAddsUnit(rest)).toBe(false);
  });
});

describe("joinPastedLines (pasting into the street field)", () => {
  const clip = (text: string) => ({ getData: (type: string) => (type === "text/plain" ? text : "") });
  it("joins a multi-line address with commas", () => {
    expect(joinPastedLines(clip("123 Main St,\r\nApt 4\n\nSpringfield"))).toBe("123 Main St, Apt 4, Springfield");
  });
  it("lets a one-line paste through", () => {
    expect(joinPastedLines(clip("123 Main St"))).toBeNull();
  });
  it("lets a paste event without clipboard data through instead of throwing", () => {
    expect(joinPastedLines(null)).toBeNull();
    expect(joinPastedLines(undefined)).toBeNull();
  });
});
