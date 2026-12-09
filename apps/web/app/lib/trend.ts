// Turns daily counts into what a trend chart shows. Shared by server and browser, so no
// D1 here. This is where the privacy rules live:
//   - Every count a page gets is rounded to the nearest ROUND_TO, so comparing two charts,
//     or a chart with a total, can't recover a small count by subtraction.
//   - Anything under MIN_PUBLIC_COUNT goes out as null ("fewer than 5"), the same as zero,
//     so a chart never tells whether one person or nobody wrote.
//   - Only finished weeks count. Bars change once a week, not every hour, so watching the
//     page doesn't reveal single sends as they happen.
//   - Rising topics are worked out from the published (rounded, hidden) weekly values only.
import { MIN_PUBLIC_COUNT } from "./constants";

export interface DayCount {
  /** UTC date, YYYY-MM-DD. */
  day: string;
  people: number;
}

export interface TopicDayCount extends DayCount {
  slug: string;
  name: string;
}

export type Grain = "week" | "month" | "quarter" | "year";

export interface TrendBar {
  /** Full label for the readout and table: "Week of Mar 2, 2026", "March 2026". */
  label: string;
  /** Rounded; null when fewer than MIN_PUBLIC_COUNT people (including none). */
  people: number | null;
  /** The month, quarter or year we're in now: only its finished weeks are counted. */
  partial: boolean;
}

export interface Trend {
  grain: Grain;
  bars: TrendBar[];
  /** Axis labels: bar index and text. */
  ticks: Array<{ index: number; label: string }>;
  /** Top of the y-axis, a whole number of `step`s. */
  max: number;
  /** Gap between gridlines. */
  step: number;
}

export interface Trends {
  /** The last 52 finished weeks (by month when weeks are too sparse). */
  year: Trend | null;
  /** Everything since the first period with enough people, when that's before the last year. */
  all: Trend | null;
}

export const ROUND_TO = 5;

/** What a page may show for a raw count: rounded, or null when under the threshold. */
export function publish(n: number, min = MIN_PUBLIC_COUNT): number | null {
  return n < min ? null : Math.max(min, Math.round(n / ROUND_TO) * ROUND_TO);
}

const DAY = 86400_000;
const at = (ymd: string) => new Date(ymd + "T00:00:00Z");

/** Monday of the week that holds `d`, UTC, as YYYY-MM-DD. */
export function mondayOf(d: Date | string): string {
  const date = typeof d === "string" ? at(d) : d;
  const t = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const dow = (new Date(t).getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  return new Date(t - dow * DAY).toISOString().slice(0, 10);
}

export function addDays(ymd: string, days: number): string {
  return new Date(at(ymd).getTime() + days * DAY).toISOString().slice(0, 10);
}

const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts });
const monthLong = fmt({ month: "long", year: "numeric" });
const monthShortYear = fmt({ month: "short", year: "numeric" });
const monthShort = fmt({ month: "short" });
const dayShort = fmt({ month: "short", day: "numeric" });
const dayLong = fmt({ month: "short", day: "numeric", year: "numeric" });

/** The period a day belongs to, as a sortable key. */
function periodOf(day: string, grain: Grain): string {
  if (grain === "week") return mondayOf(day);
  if (grain === "month") return day.slice(0, 7);
  if (grain === "quarter") return `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`;
  return day.slice(0, 4);
}

/** First day of a period, YYYY-MM-DD. */
function periodStart(key: string, grain: Grain): string {
  if (grain === "week") return key;
  if (grain === "month") return key + "-01";
  if (grain === "quarter") return `${key.slice(0, 4)}-${String((Number(key.slice(6)) - 1) * 3 + 1).padStart(2, "0")}-01`;
  return key + "-01-01";
}

function nextPeriod(key: string, grain: Grain): string {
  if (grain === "week") return addDays(key, 7);
  if (grain === "year") return String(Number(key) + 1);
  if (grain === "quarter") {
    const [y, q] = [Number(key.slice(0, 4)), Number(key.slice(6))];
    return q === 4 ? `${y + 1}-Q1` : `${y}-Q${q + 1}`;
  }
  const [y, m] = [Number(key.slice(0, 4)), Number(key.slice(5, 7))];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

function labelFor(key: string, grain: Grain): string {
  if (grain === "week") return `Week of ${dayLong.format(at(key))}`;
  if (grain === "month") return monthLong.format(at(key + "-01"));
  if (grain === "quarter") return `${["Jan–Mar", "Apr–Jun", "Jul–Sep", "Oct–Dec"][Number(key.slice(6)) - 1]} ${key.slice(0, 4)}`;
  return key;
}

function shortLabel(key: string, grain: Grain): string {
  if (grain === "week") return dayShort.format(at(key));
  if (grain === "month") return monthShortYear.format(at(key + "-01"));
  if (grain === "quarter") return `Q${key.slice(6)} ${key.slice(0, 4)}`;
  return key;
}

function ticksFor(keys: string[], grain: Grain): Trend["ticks"] {
  let ticks: Trend["ticks"] = [];
  keys.forEach((key, index) => {
    if (grain === "year") return void ticks.push({ index, label: key });
    if (grain === "quarter") return void (key.endsWith("Q1") && ticks.push({ index, label: key.slice(0, 4) }));
    // The first of a month inside this bar: the month's own bar, or the week that holds it.
    const start = periodStart(key, grain);
    const first = grain === "month" ? start : addDays(start, 6).slice(0, 8) + "01";
    if (first < start) return;
    const m = Number(first.slice(5, 7));
    const every = grain === "month" && keys.length > 24 ? 12 : 3;
    if ((m - 1) % every !== 0) return;
    ticks.push({ index, label: m === 1 ? monthShortYear.format(at(first)) : monthShort.format(at(first)) });
  });
  // Few enough labels to fit side by side on a phone ("2026" is shorter than "Jan 2026").
  const most = grain === "year" || grain === "quarter" ? 6 : 5;
  if (ticks.length > most) {
    const step = Math.ceil(ticks.length / most);
    ticks = ticks.filter((_, i) => i % step === 0);
  }
  // A short chart may cross no labelled boundary: label its ends instead.
  if (ticks.length === 0 && keys.length > 0) {
    ticks = [{ index: 0, label: shortLabel(keys[0], grain) }];
    if (keys.length > 1) ticks.push({ index: keys.length - 1, label: shortLabel(keys[keys.length - 1], grain) });
  }
  return ticks;
}

/** Gridline spacing: the smallest 1, 2 or 5 × 10ⁿ that reaches the top in three lines or fewer. */
function gridStep(top: number): number {
  if (top <= 0) return MIN_PUBLIC_COUNT;
  for (let mag = 1; ; mag *= 10) for (const f of [1, 2, 5]) if (f * mag * 3 >= top) return f * mag;
}

interface Buckets {
  keys: string[];
  bars: TrendBar[];
}

/** One bar per period from `first` through `last` (keys), counting only days before `cutoff`. */
function bucket(rows: DayCount[], grain: Grain, first: string, last: string, cutoff: string, min: number): Buckets {
  const sums = new Map<string, number>();
  for (const r of rows) {
    if (r.day >= cutoff) continue;
    const k = periodOf(r.day, grain);
    if (k < first || k > last) continue;
    sums.set(k, (sums.get(k) ?? 0) + r.people);
  }
  const keys: string[] = [];
  for (let k = first; k <= last; k = nextPeriod(k, grain)) keys.push(k);
  const bars = keys.map((k) => ({
    label: labelFor(k, grain),
    people: publish(sums.get(k) ?? 0, min),
    partial: periodStart(nextPeriod(k, grain), grain) > cutoff,
  }));
  return { keys, bars };
}

/**
 * Drop empty bars before the first one with enough people (a topic that only started
 * recently, or history that begins mid-year), keeping at least `keep` bars.
 */
function trimLead(b: Buckets, keep: number): Buckets {
  const first = b.bars.findIndex((x) => x.people !== null);
  const cut = Math.max(0, Math.min(first < 0 ? 0 : first, b.bars.length - keep));
  return { keys: b.keys.slice(cut), bars: b.bars.slice(cut) };
}

const visible = (bars: TrendBar[]) => bars.filter((b) => b.people !== null).length;

function toTrend({ keys, bars }: Buckets, grain: Grain): Trend {
  const top = Math.max(0, ...bars.map((b) => b.people ?? 0));
  const step = gridStep(top);
  return { grain, bars, ticks: ticksFor(keys, grain), max: Math.max(1, Math.ceil(top / step)) * step, step };
}

/**
 * Both chart ranges for one topic or legislator. Sparse data moves to coarser periods
 * (weeks, then months, quarters, years) so most bars clear the threshold; with too
 * little to show, a range is null and the page shows no chart.
 */
export function buildTrends(rows: DayCount[], { now = new Date(), min = MIN_PUBLIC_COUNT } = {}): Trends {
  const cutoff = mondayOf(now); // this week isn't finished: leave it out
  const yearStart = addDays(cutoff, -364);
  const lastDay = addDays(cutoff, -1);

  let year: Trend | null = null;
  const weekly = trimLead(bucket(rows, "week", yearStart, addDays(cutoff, -7), cutoff, min), 12);
  if (visible(weekly.bars) >= 8) year = toTrend(weekly, "week");
  else {
    // Whole months only: the first month starts on or after the window does.
    const firstMonth = yearStart.endsWith("-01") ? yearStart.slice(0, 7) : nextPeriod(yearStart.slice(0, 7), "month");
    const monthly = trimLead(bucket(rows, "month", firstMonth, lastDay.slice(0, 7), cutoff, min), 6);
    if (visible(monthly.bars) >= 3) year = toTrend(monthly, "month");
  }

  let all: Trend | null = null;
  const earliest = rows[0]?.day;
  if (earliest && earliest < yearStart) {
    const spanMonths =
      (Number(lastDay.slice(0, 4)) - Number(earliest.slice(0, 4))) * 12 + Number(lastDay.slice(5, 7)) - Number(earliest.slice(5, 7)) + 1;
    const grains: Grain[] = spanMonths <= 24 ? ["month", "quarter", "year"] : spanMonths <= 96 ? ["quarter", "year"] : ["year"];
    for (const g of grains) {
      const b = bucket(rows, g, periodOf(earliest, g), periodOf(lastDay, g), cutoff, min);
      // Start at the first period with enough people, so the axis never dates a lone
      // early message. Only worth showing if that's earlier than the past-year view.
      const lead = b.bars.findIndex((x) => x.people !== null);
      if (lead < 0 || periodStart(b.keys[lead], g) >= yearStart) continue;
      const shown = { keys: b.keys.slice(lead), bars: b.bars.slice(lead) };
      if (visible(shown.bars) >= (g === "year" ? 2 : 3)) {
        all = toTrend(shown, g);
        break;
      }
    }
  }
  return { year, all };
}

export interface RisingTopic {
  slug: string;
  name: string;
  /** Percent change in people per week; null when the earlier weeks were under the threshold. */
  change: number | null;
  /** The last 12 finished weeks as published: rounded, null under the threshold. */
  spark: Array<number | null>;
}

export const MIN_RISING = 25;

/**
 * Topics with the most growth: people per week in the last four finished weeks against
 * the eight before them. Worked out from the published weekly values only, so the list
 * and its percentages say nothing the sparklines don't. Small bases are damped so one
 * busy week on a quiet topic doesn't win.
 */
export function risingTopics(rows: TopicDayCount[], { now = new Date(), limit = 6, min = MIN_PUBLIC_COUNT } = {}): RisingTopic[] {
  const cutoff = mondayOf(now);
  const weeks = Array.from({ length: 12 }, (_, i) => addDays(cutoff, -7 * (12 - i)));
  const byTopic = new Map<string, { name: string; counts: Map<string, number> }>();
  for (const r of rows) {
    if (r.day < weeks[0] || r.day >= cutoff) continue;
    const t = byTopic.get(r.slug) ?? { name: r.name, counts: new Map() };
    const w = mondayOf(r.day);
    t.counts.set(w, (t.counts.get(w) ?? 0) + r.people);
    byTopic.set(r.slug, t);
  }
  const out: Array<RisingTopic & { score: number; recent: number }> = [];
  for (const [slug, t] of byTopic) {
    const spark = weeks.map((w) => publish(t.counts.get(w) ?? 0, min));
    const shown = spark.map((n) => n ?? 0);
    const recent = shown.slice(8).reduce((a, b) => a + b, 0);
    const before = shown.slice(0, 8).reduce((a, b) => a + b, 0) / 2; // eight weeks, scaled to four
    if (recent < MIN_RISING || recent < before * 1.25) continue;
    out.push({
      slug,
      name: t.name,
      change: before >= min ? Math.round(((recent - before) / before) * 100) : null,
      spark,
      score: recent / (before + 10),
      recent,
    });
  }
  return out
    .sort((a, b) => b.score - a.score || b.recent - a.recent || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ score: _score, recent: _recent, ...r }) => r);
}
