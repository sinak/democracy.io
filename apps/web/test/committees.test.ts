import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LegislatorIndex, type Legislator } from "@dio/core";
import { COMMITTEE_TOPICS, committeeSeats, isStale, type RawCommittee, type RawMembership } from "../app/lib/committees";
import { freshDb } from "./helpers/d1";

const member = (id: string, chamber: "house" | "senate"): Legislator => ({
  bioguideId: id, title: chamber === "house" ? "Rep" : "Sen", chamber, firstName: "A", lastName: id, fullName: `A ${id}`, state: "CA", district: chamber === "house" ? 1 : null, slug: id.toLowerCase(), servingSince: "2021-01-03", termEnd: "2027-01-03",
});
const index = new LegislatorIndex([member("H1", "house"), member("H2", "house"), member("S1", "senate")], 119);

const committees: RawCommittee[] = [
  { type: "house", name: "House Committee on the Budget", thomas_id: "HSBU" },
  { type: "house", name: "House Committee on Agriculture", thomas_id: "HSAG", url: "https://agriculture.house.gov/", subcommittees: [{ name: "Forestry", thomas_id: "15" }, { name: "Nutrition", thomas_id: "03" }] },
  { type: "senate", name: "United States Senate Caucus on International Narcotics Control", thomas_id: "SCNC" },
];
const membership: RawMembership = {
  HSBU: [{ bioguide: "H1" }, { bioguide: "H2" }],
  HSAG: [{ bioguide: "H1", title: "Ranking Member" }],
  HSAG15: [{ bioguide: "H1", title: "Ex Officio" }],
  HSAG03: [{ bioguide: "H1", title: "Chair" }],
  SCNC: [{ bioguide: "S1" }],
};

describe("committeeSeats", () => {
  it("lists a member's seats, the ones they lead first, without automatic subcommittee seats", () => {
    const seats = committeeSeats(committees, membership, index);
    expect(seats.get("H1")).toEqual([
      { name: "Committee on Agriculture", url: "https://agriculture.house.gov/", title: "Ranking Member", topic: "agriculture-and-food", subcommittees: [{ name: "Nutrition", title: "Chair" }] },
      { name: "Committee on the Budget", url: undefined, title: null, topic: "economics-and-public-finance", subcommittees: [] },
    ]);
    expect(seats.get("S1")![0].name).toBe("Caucus on International Narcotics Control");
  });

  it("shows none once the lists are the last Congress's", () => {
    // After January 3: the file still lists members who have left the House.
    const old: RawMembership = { ...membership, HSBU: [{ bioguide: "H1" }, { bioguide: "H2" }, { bioguide: "LEFT1" }] };
    expect(isStale(old, index, "house")).toBe(true);
    expect(isStale(old, index, "senate")).toBe(false);
    const seats = committeeSeats(committees, old, index);
    expect(seats.get("H1")).toBeUndefined();
    expect(seats.get("S1")).toHaveLength(1);
  });

  it("drops a new senator's old House seats", () => {
    const lists: RawMembership = { HSBU: [{ bioguide: "H1" }, { bioguide: "S1" }], SCNC: [{ bioguide: "S1" }] };
    // Enough other members that one move doesn't make the House lists look old.
    const many = Array.from({ length: 40 }, (_, i) => member(`M${i}`, "house"));
    const big = new LegislatorIndex([...many, member("H1", "house"), member("S1", "senate")], 119);
    const seats = committeeSeats(committees, { ...lists, HSBU: [...lists.HSBU, ...many.map((m) => ({ bioguide: m.bioguideId }))] }, big);
    expect(seats.get("H1")).toHaveLength(1);
    expect(seats.get("S1")!.map((c) => c.name)).toEqual(["Caucus on International Narcotics Control"]);
  });

  it("counts someone who moved from the House to the Senate as gone from the House lists", () => {
    expect(isStale({ HSBU: [{ bioguide: "S1" }, { bioguide: "H1" }] }, index, "house")).toBe(true);
  });
});

describe("COMMITTEE_TOPICS", () => {
  let db: D1Database;
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    ({ db, dispose } = await freshDb());
  });
  afterAll(() => dispose());

  it("only names topics that exist", async () => {
    const { results } = await db.prepare("SELECT slug FROM issues WHERE kind = 'policy_area'").all<{ slug: string }>();
    const slugs = new Set(results.map((r) => r.slug));
    expect(Object.values(COMMITTEE_TOPICS).filter((s) => !slugs.has(s))).toEqual([]);
  });
});
