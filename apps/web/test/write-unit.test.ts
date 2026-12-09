import { describe, expect, it } from "vitest";
import { parseUnit, withUnit, type VerifiedAddress } from "../app/lib/address.server";
import { makePOTCMessage } from "@dio/core";

const base: VerifiedAddress = {
  address: "2000 Grand Concourse, Bronx NY 10457-6302",
  district: "15",
  state: "NY",
  components: { primaryNumber: "2000", streetName: "Grand", streetSuffix: "Concourse", cityName: "Bronx", stateAbbreviation: "NY", zipcode: "10457", plus4Code: "6302" },
};

function street(a: VerifiedAddress) {
  return makePOTCMessage(
    { bioguideId: "S000001", subject: "s", message: "m", canonicalAddress: a, sender: { firstName: "A", lastName: "B", email: "a@b.co" } } as never,
    null,
    "democracy.io",
  ).fields;
}

describe("parseUnit (the unit field on the write page)", () => {
  it.each([
    ["Apt 4B", "Apt", "4B"],
    ["apt. 4b", "Apt", "4B"],
    ["Apt 4B.", "Apt", "4B"],
    ["Apt-4B", "Apt", "4B"],
    ["Apt4B", "Apt", "4B"],
    ["Apt # 4B", "Apt", "4B"],
    ["# 4B", undefined, "4B"],
    ["2nd Floor", "Fl", "2"],
    ["Unit PH", "Unit", "PH"],
    ["Suite 300", "Ste", "300"],
    ["Unit #12", "Unit", "12"],
    ["#4B", undefined, "4B"],
    ["4B", undefined, "4B"],
    ["Apt B", "Apt", "B"],
    ["Bldg 2, Apt 4", "Bldg 2 Apt", "4"],
    ["Rear", "Rear", undefined],
    ["Penthouse", "Ph", undefined],
  ])("%s", (raw, designator, number) => {
    expect(parseUnit(raw)).toEqual({ designator, number });
  });

  it("treats none and n/a as blank", () => {
    for (const raw of ["", "  ", "None", "N/A", "n/a."]) expect(parseUnit(raw)).toBe("blank");
  });

  it("refuses what isn't a unit", () => {
    for (const raw of [
      "Apt", "#Apt 4B", "FLA", "<script>", "constructor 1", "toString", "Apt Apt 4", "x".repeat(40), "hello there",
      "4 B", "No 4", "4-", "Apartment 104, Building 2, Ste 305",
    ]) {
      expect(parseUnit(raw)).toBeNull();
    }
  });
});

describe("withUnit", () => {
  it("adds the unit to the label and components, and keeps the ZIP+4 offices may require", () => {
    const a = withUnit(base, "apt. 4b")!;
    expect(a.address).toBe("2000 Grand Concourse Apt 4B, Bronx NY 10457-6302");
    expect(a.components).toMatchObject({ secondaryDesignator: "Apt", secondaryNumber: "4B", plus4Code: "6302" });
    expect(a.district).toBe("15");
    const f = street(a);
    expect(f.$ADDRESS_STREET).toBe("2000 Grand Concourse Apt 4B");
    expect(f.$ADDRESS_ZIP4).toBe("6302");
  });

  it("doesn't count a bare 'Apt' from Smarty as a unit, or send it", () => {
    const bare = { ...base, components: { ...base.components, secondaryDesignator: "Apt" } };
    expect(street(bare).$ADDRESS_STREET).toBe("2000 Grand Concourse");
    expect(withUnit(bare, "Apt 9")?.components.secondaryNumber).toBe("9");
  });

  it("leaves the address alone when blank or when it already has a unit; null for junk", () => {
    expect(withUnit(base, "  ")).toBe(base);
    expect(withUnit(base, "n/a")).toBe(base);
    const rear = { ...base, components: { ...base.components, secondaryDesignator: "Rear" } };
    expect(withUnit(rear, "Apt 9")).toBe(rear);
    expect(withUnit(base, "Apt")).toBeNull();
  });

  it("sends a unit with no number (Rear) to offices too", () => {
    expect(street(withUnit(base, "Rear")!).$ADDRESS_STREET).toBe("2000 Grand Concourse Rear");
  });
});
