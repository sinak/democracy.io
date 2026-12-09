import { describe, expect, it } from "vitest";
import { withUnit, type VerifiedAddress } from "../app/lib/address.server";
import { makePOTCMessage } from "@dio/core";

const base: VerifiedAddress = {
  address: "2000 Grand Concourse, Bronx NY 10457-6302",
  district: "15",
  state: "NY",
  components: { primaryNumber: "2000", streetName: "Grand", streetSuffix: "Concourse", cityName: "Bronx", stateAbbreviation: "NY", zipcode: "10457", plus4Code: "6302" },
};

describe("withUnit (the unit field on the write page)", () => {
  it.each([
    ["Apt 4B", "Apt", "4B", "2000 Grand Concourse Apt 4B, Bronx NY 10457-6302"],
    ["apt. 4b", "Apt", "4B", "2000 Grand Concourse Apt 4B, Bronx NY 10457-6302"],
    ["Suite 300", "Ste", "300", "2000 Grand Concourse Ste 300, Bronx NY 10457-6302"],
    ["Unit #12", "Unit", "12", "2000 Grand Concourse Unit 12, Bronx NY 10457-6302"],
    ["#4B", undefined, "4B", "2000 Grand Concourse #4B, Bronx NY 10457-6302"],
    ["4B", undefined, "4B", "2000 Grand Concourse #4B, Bronx NY 10457-6302"],
  ])("%s", (raw, designator, number, label) => {
    const a = withUnit(base, raw);
    expect(a.components.secondaryDesignator).toBe(designator);
    expect(a.components.secondaryNumber).toBe(number);
    expect(a.address).toBe(label);
    expect(a.district).toBe("15");
  });

  it("leaves the address alone when blank, implausible, or already with a unit", () => {
    expect(withUnit(base, "  ")).toBe(base);
    expect(withUnit(base, "<script>")).toBe(base);
    expect(withUnit(base, "x".repeat(40))).toBe(base);
    const withOne = { ...base, components: { ...base.components, secondaryDesignator: "Apt", secondaryNumber: "2" } };
    expect(withUnit(withOne, "Apt 9")).toBe(withOne);
  });

  it("reaches the office in the street line", () => {
    const a = withUnit(base, "Apt 4B");
    const out = makePOTCMessage(
      { bioguideId: "S000001", subject: "s", message: "m", canonicalAddress: a, sender: { firstName: "A", lastName: "B", email: "a@b.co" } } as never,
      null,
      "democracy.io",
    );
    expect(out.fields.$ADDRESS_STREET).toBe("2000 Grand Concourse Apt 4B");
  });
});
