import { describe, expect, it } from "vitest";
import type { Legislator } from "@dio/core";
import { faqFor, honorific, ordinal, roleLine, seatLabel } from "../app/lib/legislator-page";

const base: Legislator = {
  bioguideId: "X",
  title: "Rep",
  chamber: "house",
  firstName: "Young",
  lastName: "Kim",
  fullName: "Young Kim",
  party: "Republican",
  state: "CA",
  district: 40,
  slug: "young-kim",
  servingSince: "2021-01-03",
};

describe("legislator page copy", () => {
  it("labels seats and roles", () => {
    expect(seatLabel(base)).toBe("California's 40th district");
    expect(seatLabel({ ...base, state: "WY", district: 0 })).toBe("Wyoming at large");
    expect(roleLine(base)).toBe("U.S. Representative for California's 40th district · Republican · In office since 2021");
    expect(honorific({ ...base, state: "DC", district: 0 })).toBe("Delegate");
    expect(honorific({ ...base, state: "PR", district: 0 })).toBe("Resident Commissioner");
  });

  it("writes ordinals correctly", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 52].map(ordinal)).toEqual([
      "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "52nd",
    ]);
  });

  it("only mentions a phone number when one is known", () => {
    expect(faqFor(base).some((f) => f.q.includes("phone"))).toBe(false);
    const withPhone = faqFor({ ...base, phone: "202-225-4111", website: "https://youngkim.house.gov/" });
    expect(withPhone.find((f) => f.q.includes("phone"))?.a).toContain("202-225-4111");
    expect(withPhone[0].a).toContain("youngkim.house.gov");
  });
});
