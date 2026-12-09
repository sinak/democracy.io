import { describe, expect, it } from "vitest";
import { tidyUnit, withUnit, type VerifiedAddress } from "../app/lib/address.server";
import { makePOTCMessage } from "@dio/core";

const base: VerifiedAddress = {
  address: "2000 Grand Concourse, Bronx NY 10457-6302",
  district: "15",
  state: "NY",
  components: { primaryNumber: "2000", streetName: "Grand", streetSuffix: "Concourse", cityName: "Bronx", stateAbbreviation: "NY", zipcode: "10457", plus4Code: "6302" },
};

function fields(a: VerifiedAddress) {
  return makePOTCMessage(
    { bioguideId: "S000001", subject: "s", message: "m", canonicalAddress: a, sender: { firstName: "A", lastName: "B", email: "a@b.co" } } as never,
    null,
    "democracy.io",
  ).fields;
}

describe("tidyUnit (the write page's unit field never rejects)", () => {
  it.each([
    ["Apt 4B", "Apt 4B"],
    ["  apt   4b. ", "apt 4b"],
    ["4b", "#4B"],
    ["# 12", "#12"],
    ["2nd Floor", "2nd Floor"],
    ["Bldg 2, Apt 4", "Bldg 2, Apt 4"],
    ["Rear", "Rear"],
    ["Apt4B", "Apt4B"],
    ["2nd", "2nd"],
    ["12a", "#12A"],
    ["Floor 2, Northeast Wing, Suite 105 Room 9", "Floor 2, Northeast Wing, Suite 105 Room"],
    ["x".repeat(60), "x".repeat(40)],
    ["a".repeat(39) + "\u{1F600}", "a".repeat(39)],
  ])("%s → %s", (raw, out) => expect(tidyUnit(raw)).toBe(out));

  it("treats nothing, none and n/a as no unit", () => {
    for (const raw of ["", "  ", "None", "N/A", "na", "-", "#", "...."]) expect(tidyUnit(raw)).toBeUndefined();
  });
});

it("stays fast on a huge paste", () => {
  const t = Date.now();
  expect(tidyUnit(".".repeat(50_000))).toBeUndefined();
  expect(Date.now() - t).toBeLessThan(50);
});

describe("withUnit", () => {
  it("adds the unit to the label and the street line offices get, keeping the ZIP+4", () => {
    const a = withUnit(base, "Apt 4B");
    expect(a.address).toBe("2000 Grand Concourse Apt 4B, Bronx NY 10457-6302");
    expect(a.district).toBe("15");
    const f = fields(a);
    expect(f.$ADDRESS_STREET).toBe("2000 Grand Concourse Apt 4B");
    expect(f.$ADDRESS_ZIP4).toBe("6302");
  });

  it("leaves the address alone when blank or when Smarty already found a unit", () => {
    expect(withUnit(base, "  ")).toBe(base);
    const withOne = { ...base, components: { ...base.components, secondaryDesignator: "Apt", secondaryNumber: "2" } };
    expect(withUnit(withOne, "Apt 9")).toBe(withOne);
  });

  it("doesn't send a bare 'Apt' from Smarty, but does send 'Rear'", () => {
    expect(fields({ ...base, components: { ...base.components, secondaryDesignator: "Apt" } }).$ADDRESS_STREET).toBe("2000 Grand Concourse");
    expect(fields({ ...base, components: { ...base.components, secondaryDesignator: "Rear" } }).$ADDRESS_STREET).toBe("2000 Grand Concourse Rear");
  });
});
