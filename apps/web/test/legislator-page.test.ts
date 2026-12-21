import { describe, expect, it, vi } from "vitest";

// A made-up listed office, so these tests don't depend on who is on the real list.
vi.mock("@dio/core", async (orig) => {
  const core = await orig<typeof import("@dio/core")>();
  return {
    ...core,
    noFormOffice: (id: string) => (id === "Z000001" ? { bioguide: "Z000001", name: "Sen. Test", reason: "retiring" as const, since: "2026-12-12" } : undefined),
  };
});
import type { Legislator } from "@dio/core";
import { countyLabel, districtTitle, faqFor, honorific, metaDescription, noFormNote, ordinal, roleLine, seatLabel } from "../app/lib/legislator-page";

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
  termEnd: "2027-01-03",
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

  it("puts the phone number in the search description when one is known", () => {
    expect(metaDescription(base)).toMatch(/^Write to Representative Young Kim/);
    expect(metaDescription({ ...base, phone: "202-225-4111" })).toMatch(/^Call 202-225-4111 or write to Representative Young Kim/);
  });

  it("asks about living in the seat, not 'at large'", () => {
    expect(faqFor(base)[0].q).toBe("Do I have to live in California's 40th district?");
    expect(faqFor({ ...base, state: "WY", district: 0 })[0].q).toBe("Do I have to live in Wyoming?");
  });

  it("names the district section", () => {
    expect(districtTitle(base)).toBe("California's 40th district");
    expect(districtTitle({ ...base, state: "WY", district: 0 })).toBe("Wyoming's only House seat");
    expect(districtTitle({ ...base, state: "PR", district: 0 })).toBe("Puerto Rico");
  });
});

describe("offices without a contact form", () => {
  const durbin: Legislator = {
    ...base,
    bioguideId: "Z000001",
    title: "Sen",
    chamber: "senate",
    firstName: "Dick",
    lastName: "Durbin",
    fullName: "Richard J. Durbin",
    party: "Democrat",
    state: "IL",
    district: null,
    slug: "dick-durbin",
    phone: "202-224-2152",
    website: "https://www.durbin.senate.gov",
  };

  it("explains why and points to the phone instead of the form", () => {
    expect(noFormNote(durbin)).toBe("Sen. Durbin is retiring when the term ends on January 3, 2027, and the office has taken down its web contact form.");
    expect(noFormNote(base)).toBeNull();
    expect(metaDescription(durbin)).not.toMatch(/Write to/);
    // Its questions are about writing through Democracy.io, which this office can't receive.
    expect(faqFor(durbin)).toEqual([]);
  });
});

describe("countyLabel", () => {
  it("uses the state's own word, and doesn't claim a cut list is all of them", () => {
    expect(countyLabel("CA", 3, true)).toBe("Counties");
    expect(countyLabel("WY", 6, false)).toBe("Main counties");
    expect(countyLabel("IN", 1, true)).toBe("County");
    expect(countyLabel("LA", 6, false)).toBe("Main parishes");
    expect(countyLabel("AK", 6, false)).toBe("Main boroughs and census areas");
    expect(countyLabel("VA", 5, true)).toBe("Counties and cities");
  });
});
