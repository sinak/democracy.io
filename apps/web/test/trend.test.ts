import { describe, expect, it } from "vitest";
import { addDays, buildTrends, mondayOf, publish, risingTopics, type DayCount, type TopicDayCount } from "../app/lib/trend";

const NOW = new Date("2026-12-09T12:00:00Z"); // a Wednesday
const THIS_WEEK = "2026-12-07";

/** `people` on the Tuesday of the week `ago` weeks before this one. */
function weeks(entries: Array<[ago: number, people: number]>): DayCount[] {
  return entries.map(([ago, people]) => ({ day: addDays(THIS_WEEK, -7 * ago + 1), people })).sort((a, b) => a.day.localeCompare(b.day));
}

describe("mondayOf", () => {
  it("maps every day of a week, Sunday included, to its Monday", () => {
    expect(mondayOf(new Date("2026-12-07T00:00:00Z"))).toBe("2026-12-07");
    expect(mondayOf(new Date("2026-12-09T23:59:59Z"))).toBe("2026-12-07");
    expect(mondayOf("2026-12-13")).toBe("2026-12-07");
    expect(mondayOf("2027-01-01")).toBe("2026-12-28");
  });
});

describe("publish", () => {
  it("rounds to the nearest 5 and hides anything under 5", () => {
    expect([0, 1, 4, 5, 7, 8, 12, 13, 179].map((n) => publish(n))).toEqual([null, null, null, 5, 5, 10, 10, 15, 180]);
  });
});

describe("buildTrends", () => {
  it("shows the last 52 finished weeks, rounded, hiding any week under five, and leaves out this week", () => {
    const rows = weeks([
      [0, 60], // this week: not finished, not shown
      [1, 41],
      [2, 4], // under the threshold
      [3, 1], // a single sender
      ...Array.from({ length: 10 }, (_, i): [number, number] => [i + 4, 20 + i]),
    ]);
    const { year, all } = buildTrends(rows, { now: NOW });
    expect(year?.grain).toBe("week");
    // Empty weeks before the first one with enough people are left off.
    expect(year?.bars).toHaveLength(13);
    expect(year?.bars[0]).toMatchObject({ label: "Week of Sep 7, 2026", people: 30, partial: false });
    expect(year!.bars.slice(-3)).toEqual([
      { label: "Week of Nov 16, 2026", people: null, partial: false },
      { label: "Week of Nov 23, 2026", people: null, partial: false },
      { label: "Week of Nov 30, 2026", people: 40, partial: false },
    ]);
    expect(year).toMatchObject({ max: 40, step: 20 });
    // Nothing from before the last year, so no all-time view.
    expect(all).toBeNull();
  });

  it("never sends a count under five, or an unrounded one, to the page", () => {
    const rows = weeks(Array.from({ length: 80 }, (_, i): [number, number] => [i, (i % 9) + 1]));
    const { year, all } = buildTrends(rows, { now: NOW });
    expect(year && all).toBeTruthy();
    for (const t of [year!, all!]) for (const b of t.bars) expect(b.people === null || (b.people >= 5 && b.people % 5 === 0)).toBe(true);
  });

  it("gives the same page whether a hidden week had nobody or one person, even with both ranges", () => {
    // Weekly bars in "Past year" and monthly or quarterly bars in "All time" cover the same weeks.
    const base = weeks(Array.from({ length: 70 }, (_, i): [number, number] => [i + 1, 10]));
    const hidden = base.findIndex((r) => r.day === addDays(THIS_WEEK, -7 * 6 + 1));
    const withNobody = base.map((r, i) => (i === hidden ? { ...r, people: 0 } : r));
    const withOne = base.map((r, i) => (i === hidden ? { ...r, people: 1 } : r));
    const a = buildTrends(withNobody, { now: NOW });
    expect(a.year && a.all).toBeTruthy();
    expect(buildTrends(withOne, { now: NOW })).toEqual(a);
  });

  it("moves to whole months when too few weeks clear the threshold, and drops the chart when months don't either", () => {
    const sparse = weeks(Array.from({ length: 52 }, (_, i): [number, number] => [i + 1, 2]));
    const { year } = buildTrends(sparse, { now: NOW });
    expect(year?.grain).toBe("month");
    // The window starts mid-December 2025, so the first whole month is January.
    expect(year?.bars[0].label).toBe("January 2026");
    expect(year?.bars.at(-1)).toMatchObject({ label: "December 2026", partial: true });
    // Two months with enough people isn't a trend.
    expect(buildTrends(weeks([[1, 9], [10, 9]]), { now: NOW }).year).toBeNull();
  });

  it("counts New Year's Day in January, not in the December its week started in", () => {
    const rows: DayCount[] = [
      { day: "2025-11-04", people: 10 },
      { day: "2025-12-30", people: 10 },
      { day: "2026-01-01", people: 7 },
      { day: "2026-02-03", people: 10 },
      { day: "2026-03-03", people: 10 },
    ];
    const { all } = buildTrends(rows, { now: NOW });
    expect(all?.grain).toBe("month");
    expect(all?.bars.slice(0, 4).map((b) => [b.label, b.people])).toEqual([
      ["November 2025", 10],
      ["December 2025", 10],
      ["January 2026", 5],
      ["February 2026", 10],
    ]);
  });

  it("starts all time at the first period with enough people, so a lone early message isn't dated", () => {
    const rows: DayCount[] = [
      { day: "2019-03-05", people: 1 }, // one early sender
      { day: "2021-02-02", people: 30 },
      { day: "2022-06-07", people: 30 },
      { day: "2023-06-06", people: 30 },
      ...weeks(Array.from({ length: 20 }, (_, i): [number, number] => [i + 1, 10])),
    ];
    const { all } = buildTrends(rows, { now: NOW });
    expect(all?.grain).toBe("quarter");
    expect(all?.bars[0]).toMatchObject({ label: "Jan–Mar 2021", people: 30 });
    expect(all?.bars.at(-1)).toMatchObject({ label: "Oct–Dec 2026", partial: true });
    expect(all?.ticks.map((t) => t.label)).toEqual(["2021", "2022", "2023", "2024", "2025", "2026"]);
  });

  it("labels the ends of a short chart that crosses no quarter", () => {
    const rows = weeks(Array.from({ length: 12 }, (_, i): [number, number] => [i + 1, 10]));
    const { year } = buildTrends(rows, { now: new Date("2026-11-20T00:00:00Z") });
    expect(year?.grain).toBe("week");
    expect(year?.ticks.length).toBeGreaterThan(0);
  });
});

describe("risingTopics", () => {
  const lastFull = "2026-11-30";
  const series = (slug: string, counts: number[]): TopicDayCount[] =>
    counts.map((people, i) => ({ slug, name: slug, day: addDays(lastFull, -7 * (counts.length - 1 - i) + 2), people }));

  it("ranks growth over the last four finished weeks and leaves out flat or small topics", () => {
    const rows = [
      ...series("surging", [10, 10, 10, 10, 10, 10, 10, 10, 30, 40, 50, 60]),
      ...series("flat", [50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50]),
      ...series("brand-new", [0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 12, 20]),
      ...series("tiny", [0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4]),
      // This week's partial count doesn't move anything.
      { slug: "flat", name: "flat", day: "2026-12-08", people: 900 },
    ];
    const rising = risingTopics(rows, { now: NOW });
    expect(rising.map((t) => t.slug)).toEqual(["surging", "brand-new"]);
    expect(rising[0].change).toBe(350); // 180 vs 40 a month
    expect(rising[1].change).toBeNull(); // nothing to compare with: shown as "New"
    expect(rising[1].spark).toEqual([null, null, null, null, null, null, null, null, null, null, 10, 20]);
    expect(rising[1]).not.toHaveProperty("recent");
  });

  it("says nothing about a hidden week that the sparkline doesn't", () => {
    const make = (hidden: number) =>
      risingTopics([...series("t", [5, 5, 5, 5, 5, 5, 5, 5, 10, 10, 10, hidden]), ...series("u", [0, 0, 0, 0, 0, 0, 0, 0, 5, 5, 11, hidden])], { now: NOW });
    const zero = make(0);
    for (const h of [1, 2, 3, 4]) expect(make(h)).toEqual(zero);
  });
});
