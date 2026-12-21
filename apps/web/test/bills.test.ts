import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { summarizeBills, type SponsoredItem } from "../app/lib/bills";
import { areaSlugs, billsFor, refreshMemberBills } from "../app/lib/bills.server";
import { freshDb } from "./helpers/d1";

const NOW = new Date("2026-12-21T12:00:00Z");
const item = (number: number, introducedDate: string, extra: Partial<SponsoredItem> = {}): SponsoredItem => ({
  congress: 119,
  introducedDate,
  latestAction: { text: "Referred to the Committee on Health." },
  number: String(number),
  policyArea: { name: "Health" },
  title: `Bill ${number}`,
  type: "HR",
  ...extra,
});

describe("summarizeBills", () => {
  it("keeps the newest bills, with the page people can read", () => {
    const { recent, total } = summarizeBills([item(1, "2026-01-01"), item(4821, "2026-12-01", { type: "SJRES", congress: 122 })], NOW);
    expect(total).toBe(2);
    expect(recent[0]).toMatchObject({ label: "S.J.Res. 4821", url: "https://www.congress.gov/bill/122nd-congress/senate-joint-resolution/4821", area: "Health", law: false });
    expect(recent[1].url).toBe("https://www.congress.gov/bill/119th-congress/house-bill/1");
  });

  it("cuts a very long title at a word", () => {
    const { recent } = summarizeBills([item(1, "2026-12-01", { title: "A bill to provide " + "assistance, ".repeat(30) })], NOW);
    expect(recent[0].title).toMatch(/ assistance…$/);
    expect(recent[0].title.length).toBeLessThanOrEqual(218);
  });

  it("leaves out amendments, simple resolutions, repeats and anything over two years old", () => {
    const s = summarizeBills(
      [
        { amendmentNumber: "12", introducedDate: "2026-12-01", type: null } as SponsoredItem,
        item(9, "2026-12-01", { type: "HRES" }),
        item(8, "2026-11-01"),
        item(8, "2026-11-01"),
        item(7, "2024-12-20"),
      ],
      NOW,
    );
    expect(s.recent.map((b) => b.label)).toEqual(["H.R. 8"]);
    expect(s.total).toBe(1);
  });

  it("ranks policy areas and copes with bills that have none yet", () => {
    const s = summarizeBills([item(1, "2026-12-01", { policyArea: null }), item(2, "2026-11-01"), item(3, "2026-10-01"), item(4, "2026-09-01", { policyArea: { name: "Energy" } })], NOW);
    // One Energy bill isn't "most often".
    expect(s.areas).toEqual([{ name: "Health", count: 2 }]);
    expect(s.recent[0].area).toBeNull();
  });

  it("leaves out areas tied for a place that isn't there, instead of picking by name", () => {
    const inAreas = (counts: Record<string, number>) => {
      let n = 0;
      return summarizeBills(Object.entries(counts).flatMap(([name, c]) => Array.from({ length: c }, () => item(++n, "2026-06-01", { policyArea: { name } }))), NOW).areas.map((a) => a.name);
    };
    expect(inAreas({ Animals: 2, Commerce: 2, Energy: 5, Health: 2 })).toEqual(["Energy"]);
    expect(inAreas({ Animals: 2, Commerce: 2, Energy: 5 })).toEqual(["Energy", "Animals", "Commerce"]);
    expect(inAreas({ Animals: 1, Commerce: 1 })).toEqual([]);
  });

  it("adds older bills that became law, but not ones already in the list", () => {
    const law = { latestAction: { text: "Became Public Law No: 119-41." } };
    const s = summarizeBills([item(1, "2026-12-01", law), ...[2, 3, 4, 5, 6].map((n) => item(n, `2026-0${n}-01`)), item(20, "2025-03-01", law)], NOW);
    expect(s.recent.filter((b) => b.law).map((b) => b.label)).toEqual(["H.R. 1"]);
    expect(s.laws.map((b) => b.label)).toEqual(["H.R. 20"]);
  });
});

describe("refreshMemberBills", () => {
  let db: D1Database;
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    ({ db, dispose } = await freshDb());
  });
  afterAll(() => dispose());
  beforeEach(() => db.prepare("DELETE FROM member_bills").run());

  const api = { apiKey: "secret-key" };
  const asked: Array<{ id: string; offset: string; key: string | null; url: string }> = [];
  const fakeApi = (answer: (id: string, offset: number) => Response) => {
    asked.length = 0;
    return (async (url: URL, init: RequestInit) => {
      const id = url.pathname.split("/")[3];
      asked.push({ id, offset: url.searchParams.get("offset")!, key: new Headers(init.headers).get("X-Api-Key"), url: url.href });
      return answer(id, Number(url.searchParams.get("offset")));
    }) as unknown as typeof fetch;
  };
  const list = (items: SponsoredItem[]) => Response.json({ sponsoredLegislation: items });

  it("stores each member's bills and leaves them alone until they're due", async () => {
    const fetchImpl = fakeApi(() => list([item(1, "2026-12-01")]));
    expect(await refreshMemberBills(db, ["A1", "B2"], api, { now: NOW, fetchImpl })).toBe(2);
    expect((await billsFor(db, "A1"))?.recent[0].label).toBe("H.R. 1");
    // The key goes in a header, not the address, which ends up in logs.
    expect(asked[0].key).toBe("secret-key");
    expect(asked[0].url).not.toContain("secret-key");
    expect(await refreshMemberBills(db, ["A1", "B2"], api, { now: new Date(NOW.getTime() + 3600_000), fetchImpl })).toBe(0);
    expect(await refreshMemberBills(db, ["A1", "B2"], api, { now: new Date(NOW.getTime() + 86_400_000), fetchImpl })).toBe(2);
  });

  it("does the members never fetched first, a batch at a time", async () => {
    const fetchImpl = fakeApi(() => list([]));
    await refreshMemberBills(db, ["A1"], api, { now: NOW, fetchImpl });
    const later = new Date(NOW.getTime() + 2 * 86_400_000);
    await refreshMemberBills(db, ["A1", "B2", "C3"], api, { now: later, batch: 2, fetchImpl: fakeApi(() => list([])) });
    expect(asked.map((a) => a.id).sort()).toEqual(["B2", "C3"]);
  });

  it("reads on through a prolific senator's pages, and stops at two years back", async () => {
    const page = (from: number, date: string) => Array.from({ length: 250 }, (_, i) => item(from + i, date));
    const fetchImpl = fakeApi((_, offset) => list(offset === 0 ? page(1, "2026-12-01") : offset === 250 ? page(300, "2020-01-01") : page(900, "2019-01-01")));
    await refreshMemberBills(db, ["A1"], api, { now: NOW, fetchImpl });
    expect(asked.map((a) => a.offset)).toEqual(["0", "250"]);
    expect((await billsFor(db, "A1"))?.total).toBe(250);
  });

  it("isn't stopped by an old bill among the new ones: the list is only roughly in order", async () => {
    const first = [...Array.from({ length: 249 }, (_, i) => item(i + 1, "2026-12-01")), item(999, "2015-07-22")];
    await refreshMemberBills(db, ["A1"], api, { now: NOW, fetchImpl: fakeApi((_, offset) => list(offset === 0 ? first : [item(500, "2025-03-14")])) });
    expect((await billsFor(db, "A1"))?.total).toBe(250);
  });

  it("keeps the last good copy when the API fails, says so, and tries again in a few hours", async () => {
    await refreshMemberBills(db, ["A1"], api, { now: NOW, fetchImpl: fakeApi(() => list([item(1, "2026-12-01")])) });
    const later = new Date(NOW.getTime() + 86_400_000);
    const down = fakeApi(() => new Response("busy", { status: 503 }));
    await expect(refreshMemberBills(db, ["A1"], api, { now: later, fetchImpl: down })).rejects.toThrow("1 of 1 members failed: Congress.gov API answered HTTP 503");
    expect((await billsFor(db, "A1"))?.total).toBe(1);
    expect(await refreshMemberBills(db, ["A1"], api, { now: new Date(later.getTime() + 4 * 3600_000), fetchImpl: fakeApi(() => list([])) })).toBe(1);
  });

  it("gives up early when every call fails, and skips a member the API doesn't know", async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `M${i}`);
    await expect(refreshMemberBills(db, ids, api, { now: NOW, fetchImpl: fakeApi(() => new Response("", { status: 403 })) })).rejects.toThrow("HTTP 403");
    expect(asked.length).toBeLessThan(12);
    expect(await refreshMemberBills(db, ["NEW1"], api, { now: NOW, fetchImpl: fakeApi(() => new Response("", { status: 404 })) })).toBe(1);
    expect(await billsFor(db, "NEW1")).toBeNull();
  });

  it("keeps a member's bills, and says so, if the API stops knowing them", async () => {
    await refreshMemberBills(db, ["A1"], api, { now: NOW, fetchImpl: fakeApi(() => list([item(1, "2026-12-01")])) });
    const gone = fakeApi(() => new Response("", { status: 404 }));
    await expect(refreshMemberBills(db, ["A1"], api, { now: new Date(NOW.getTime() + 86_400_000), fetchImpl: gone })).rejects.toThrow("no longer knows");
    expect((await billsFor(db, "A1"))?.total).toBe(1);
  });

  it("does nothing without a key", async () => {
    expect(await refreshMemberBills(db, ["A1"], {}, { now: NOW, fetchImpl: fakeApi(() => list([])) })).toBe(0);
    expect(asked).toHaveLength(0);
    expect(await billsFor(db, "A1")).toBeNull();
  });

  it("knows the topic page for Congress.gov's policy areas", async () => {
    const slugs = await areaSlugs(db);
    expect(slugs["Armed Forces and National Security"]).toBe("armed-forces-and-national-security");
    expect(Object.keys(slugs).length).toBeGreaterThan(30);
  });
});
