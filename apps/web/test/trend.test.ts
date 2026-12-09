import { describe, expect, it } from "vitest";
import { addDays, buildTrends, mondayOf, risingTopics, type TopicWeekCount, type WeekCount } from "../app/lib/trend";

const NOW = new Date("2026-12-09T12:00:00Z"); // a Wednesday
const THIS_WEEK = "2026-12-07";

/** `n` people in each of the weeks `ago` weeks before this one. */
function weeks(entries: Array<[ago: number, people: number]>): WeekCount[] {
  return entries.map(([ago, people]) => ({ week: addDays(THIS_WEEK, -7 * ago), people })).sort((a, b) => a.week.localeCompare(b.week));
}

describe("mondayOf", () => {
  it("maps every day of a week, Sunday included, to its Monday", () => {
    expect(mondayOf(new Date("2026-12-07T00:00:00Z"))).toBe("2026-12-07");
    expect(mondayOf(new Date("2026-12-09T23:59:59Z"))).toBe("2026-12-07");
    expect(mondayOf(new Date("2026-12-13T23:59:59Z"))).toBe("2026-12-07");
    expect(mondayOf(new Date("2027-01-01T08:00:00Z"))).toBe("2026-12-28");
  });
});

describe("buildTrends", () => {
  it("shows the past year by week, hiding any week under five people, and marks this week as partial", () => {
    const rows = weeks([
      [0, 6],
      [1, 40],
      [2, 4], // under the threshold
      [3, 1], // a single sender
      ...Array.from({ length: 10 }, (_, i): [number, number] => [i + 4, 20 + i]),
    ]);
    const { year, all } = buildTrends(rows, { now: NOW });
    expect(year?.grain).toBe("week");
    // Empty weeks before the first one with enough people are left off.
    expect(year?.bars).toHaveLength(14);
    expect(year?.bars[0]).toMatchObject({ label: "Week of Sep 7, 2026", people: 29 });
    const last = year!.bars.slice(-4);
    expect(last.map((b) => b.people)).toEqual([null, null, 40, 6]);
    expect(last[3]).toMatchObject({ partial: true, label: "Week of Dec 7, 2026" });
    expect(year).toMatchObject({ max: 40, step: 20 });
    // Nothing from before the last year, so no all-time view.
    expect(all).toBeNull();
  });

  it("never sends a raw count under the threshold to the page", () => {
    const rows = weeks(Array.from({ length: 60 }, (_, i): [number, number] => [i, (i % 5) + 1]));
    const { year, all } = buildTrends(rows, { now: NOW });
    for (const t of [year, all]) for (const b of t?.bars ?? []) expect(b.people === null || b.people >= 5).toBe(true);
  });

  it("moves to months when too few weeks clear the threshold, and drops the chart when months don't either", () => {
    // About two people a week: no week reaches five, but most months do.
    const sparse = weeks(Array.from({ length: 52 }, (_, i): [number, number] => [i, 2]));
    expect(buildTrends(sparse, { now: NOW }).year?.grain).toBe("month");
    // Two months with enough people isn't a trend.
    expect(buildTrends(weeks([[1, 9], [10, 9]]), { now: NOW }).year).toBeNull();
  });

  it("starts all time at the first period with enough people, so a lone early message isn't dated", () => {
    const rows: WeekCount[] = [
      { week: "2019-03-04", people: 1 }, // one early sender
      { week: "2021-02-01", people: 30 },
      { week: "2022-06-06", people: 30 },
      { week: "2023-06-05", people: 30 },
      ...weeks(Array.from({ length: 20 }, (_, i): [number, number] => [i, 10])),
    ];
    const { all } = buildTrends(rows, { now: NOW });
    expect(all?.grain).toBe("quarter");
    expect(all?.bars[0]).toMatchObject({ label: "Jan–Mar 2021", people: 30 });
    expect(all?.bars.at(-1)).toMatchObject({ label: "Oct–Dec 2026", partial: true });
    expect(all?.ticks.map((t) => t.label)).toEqual(["2021", "2022", "2023", "2024", "2025", "2026"]);
  });
});

describe("risingTopics", () => {
  const lastFull = "2026-11-30";
  const series = (slug: string, counts: number[]): TopicWeekCount[] =>
    counts.map((people, i) => ({ slug, name: slug, week: addDays(lastFull, -7 * (counts.length - 1 - i)), people }));

  it("ranks growth over the last four full weeks and leaves out flat or small topics", () => {
    const rows = [
      ...series("surging", [10, 10, 10, 10, 10, 10, 10, 10, 30, 40, 50, 60]),
      ...series("flat", [50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50]),
      ...series("brand-new", [0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 12, 20]),
      ...series("tiny", [0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4]),
      // This week's partial count doesn't move anything.
      { slug: "flat", name: "flat", week: "2026-12-07", people: 900 },
    ];
    const rising = risingTopics(rows, { now: NOW });
    expect(rising.map((t) => t.slug)).toEqual(["surging", "brand-new"]);
    expect(rising[0].change).toBe(350); // 180 vs 40
    expect(rising[1].change).toBeNull(); // nothing to compare with: shown as "New"
    expect(rising[1].spark).toEqual([null, null, null, null, null, null, null, null, null, null, 12, 20]);
    expect(rising[1]).not.toHaveProperty("recent");
  });
});
