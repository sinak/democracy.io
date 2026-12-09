// Turns weekly counts into what a trend chart shows. Shared by server and browser, so no
// D1 here. This is where the privacy rule lives: any bar with fewer than MIN_PUBLIC_COUNT
// people is sent to the page as null ("fewer than 5"), the same as an empty week, so a
// chart never tells whether one person or nobody wrote. Raw counts stay on the server.
import { MIN_PUBLIC_COUNT } from "./constants";

export interface WeekCount {
  /** Monday the week starts on, YYYY-MM-DD (UTC). */
  week: string;
  people: number;
}

export interface TopicWeekCount extends WeekCount {
  slug: string;
  name: string;
}

export type Grain = "week" | "month" | "quarter" | "year";

export interface TrendBar {
  /** Full label for the readout and table: "Week of Mar 2, 2026", "March 2026". */
  label: string;
  /** null when fewer than MIN_PUBLIC_COUNT people (including none). */
  people: number | null;
  /** The bar for the period we're in now, still filling up. */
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
  /** The last 52 weeks (by month when weeks are too sparse). */
  year: Trend | null;
  /** Everything since the first period with enough people, when that's before the last year. */
  all: Trend | null;
}

const DAY = 86400_000;

/** Monday of the week that holds `d`, UTC, as YYYY-MM-DD. */
export function mondayOf(d: Date): string {
  const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const dow = (new Date(t).getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  return new Date(t - dow * DAY).toISOString().slice(0, 10);
}

export function addDays(ymd: string, days: number): string {
  return new Date(Date.parse(ymd + "T00:00:00Z") + days * DAY).toISOString().slice(0, 10);
}

const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts });
const monthLong = fmt({ month: "long", year: "numeric" });
const monthShort = fmt({ month: "short" });
const dayLong = fmt({ month: "short", day: "numeric", year: "numeric" });
const at = (ymd: string) => new Date(ymd + "T00:00:00Z");

/** The period a week belongs to (by its Monday), as a sortable key. */
function periodOf(week: string, grain: Grain): string {
  if (grain === "week") return week;
  const y = week.slice(0, 4);
  const m = Number(week.slice(5, 7));
  if (grain === "month") return week.slice(0, 7);
  if (grain === "quarter") return `${y}-Q${Math.ceil(m / 3)}`;
  return y;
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
  if (grain === "quarter") {
    const q = Number(key.slice(6));
    const names = ["Jan–Mar", "Apr–Jun", "Jul–Sep", "Oct–Dec"];
    return `${names[q - 1]} ${key.slice(0, 4)}`;
  }
  return key;
}

/** The month (1-12) and year a period starts in. */
function startOf(key: string, grain: Grain): { y: number; m: number } {
  if (grain === "year") return { y: Number(key), m: 1 };
  if (grain === "quarter") return { y: Number(key.slice(0, 4)), m: (Number(key.slice(6)) - 1) * 3 + 1 };
  return { y: Number(key.slice(0, 4)), m: Number(key.slice(5, 7)) };
}

function ticksFor(keys: string[], grain: Grain): Trend["ticks"] {
  let ticks: Trend["ticks"] = [];
  let prev: { y: number; m: number } | null = null;
  keys.forEach((key, index) => {
    const s = startOf(key, grain);
    const newMonth = !prev || prev.m !== s.m || prev.y !== s.y;
    const newYear = !prev || prev.y !== s.y;
    prev = s;
    if (index === 0 && grain === "week") return; // the first week rarely starts a month
    if (grain === "year" || grain === "quarter") {
      if (newYear && s.m === 1) ticks.push({ index, label: String(s.y) });
    } else if (newMonth && (s.m - 1) % 3 === 0) {
      ticks.push({ index, label: s.m === 1 ? `${monthShort.format(at(`${s.y}-01-01`))} ${s.y}` : monthShort.format(at(`${s.y}-${String(s.m).padStart(2, "0")}-01`)) });
    }
  });
  // Few enough labels to fit side by side on a phone ("2026" is shorter than "Jan 2026").
  const most = grain === "year" || grain === "quarter" ? 6 : 5;
  if (ticks.length > most) {
    const step = Math.ceil(ticks.length / most);
    ticks = ticks.filter((_, i) => i % step === 0);
  }
  return ticks;
}

/** Gridline spacing: the smallest 1, 2 or 5 × 10ⁿ that reaches the top in three lines or fewer. */
function gridStep(top: number): number {
  if (top <= 0) return MIN_PUBLIC_COUNT;
  for (let mag = 1; ; mag *= 10) for (const f of [1, 2, 5]) if (f * mag * 3 >= top) return f * mag;
}

/** Bars from the period holding `from` through the one holding `to`. */
function bucket(rows: WeekCount[], grain: Grain, from: string, to: string, min: number): { keys: string[]; bars: TrendBar[] } {
  const sums = new Map<string, number>();
  for (const r of rows) {
    if (r.week < from || r.week > to) continue;
    const k = periodOf(r.week, grain);
    sums.set(k, (sums.get(k) ?? 0) + r.people);
  }
  const keys: string[] = [];
  const last = periodOf(to, grain);
  for (let k = periodOf(from, grain); k <= last; k = nextPeriod(k, grain)) keys.push(k);
  const bars = keys.map((k, i) => {
    const n = sums.get(k) ?? 0;
    return { label: labelFor(k, grain), people: n >= min ? n : null, partial: i === keys.length - 1 };
  });
  return { keys, bars };
}

function toTrend(keys: string[], bars: TrendBar[], grain: Grain): Trend {
  const top = Math.max(0, ...bars.map((b) => b.people ?? 0));
  const step = gridStep(top);
  return { grain, bars, ticks: ticksFor(keys, grain), max: Math.max(1, Math.ceil(top / step)) * step, step };
}

/**
 * Drop empty bars before the first one with enough people (a topic that only started
 * recently, or history that begins mid-year), keeping at least `keep` bars.
 */
function trimLead(b: { keys: string[]; bars: TrendBar[] }, keep: number) {
  const first = b.bars.findIndex((x) => x.people !== null);
  const cut = Math.max(0, Math.min(first < 0 ? 0 : first, b.bars.length - keep));
  return { keys: b.keys.slice(cut), bars: b.bars.slice(cut) };
}

const visible = (bars: TrendBar[]) => bars.filter((b) => b.people !== null).length;

/**
 * Both chart ranges for one topic or legislator. Sparse data moves to coarser periods
 * (weeks, then months, quarters, years) so most bars clear the threshold; with too
 * little to show, a range is null and the page shows no chart.
 */
export function buildTrends(rows: WeekCount[], { now = new Date(), min = MIN_PUBLIC_COUNT } = {}): Trends {
  const thisWeek = mondayOf(now);
  const yearStart = addDays(thisWeek, -7 * 51);

  let year: Trend | null = null;
  const weekly = trimLead(bucket(rows, "week", yearStart, thisWeek, min), 12);
  if (visible(weekly.bars) >= 8) year = toTrend(weekly.keys, weekly.bars, "week");
  else {
    const monthly = trimLead(bucket(rows, "month", yearStart, thisWeek, min), 6);
    if (visible(monthly.bars) >= 3) year = toTrend(monthly.keys, monthly.bars, "month");
  }

  // All time starts at the first month with enough people, so the axis itself never
  // dates a lone early message.
  let all: Trend | null = null;
  const months = bucket(rows, "month", rows[0]?.week ?? thisWeek, thisWeek, min);
  const firstShown = months.bars.findIndex((b) => b.people !== null);
  if (firstShown >= 0) {
    const start = months.keys[firstShown] + "-01";
    if (start < yearStart.slice(0, 7) + "-01") {
      const spanMonths = months.keys.length - firstShown;
      const grains: Grain[] = spanMonths <= 24 ? ["month", "quarter", "year"] : spanMonths <= 96 ? ["quarter", "year"] : ["year"];
      for (const g of grains) {
        // A week whose Monday falls before `start` belongs to an earlier period.
        const b = bucket(rows, g, start, thisWeek, min);
        const lead = b.bars.findIndex((x) => x.people !== null);
        const keys = b.keys.slice(lead);
        const bars = b.bars.slice(lead);
        if (lead >= 0 && visible(bars) >= (g === "year" ? 2 : 3)) {
          all = toTrend(keys, bars, g);
          break;
        }
      }
    }
  }
  return { year, all };
}

export interface RisingTopic {
  slug: string;
  name: string;
  /** Percent change from the four weeks before that; null when that was below the threshold. */
  change: number | null;
  /** The last 12 full weeks, null for any week under the threshold. */
  spark: Array<number | null>;
}

export const MIN_RISING = 25;

/**
 * Topics with the most growth: the last four full weeks against the eight before them
 * (scaled to four). Small bases are damped so one busy week on a quiet topic doesn't win.
 */
export function risingTopics(rows: TopicWeekCount[], { now = new Date(), limit = 6, min = MIN_PUBLIC_COUNT } = {}): RisingTopic[] {
  const lastFull = addDays(mondayOf(now), -7);
  const weeks = Array.from({ length: 12 }, (_, i) => addDays(lastFull, -7 * (11 - i)));
  const byTopic = new Map<string, { name: string; counts: Map<string, number> }>();
  for (const r of rows) {
    const t = byTopic.get(r.slug) ?? { name: r.name, counts: new Map() };
    t.counts.set(r.week, (t.counts.get(r.week) ?? 0) + r.people);
    byTopic.set(r.slug, t);
  }
  // Only the change and the sparkline leave the server: an exact four-week total next to
  // weekly bars could give away a week that's under the threshold by subtraction.
  const out: Array<RisingTopic & { score: number; recent: number }> = [];
  for (const [slug, t] of byTopic) {
    const series = weeks.map((w) => t.counts.get(w) ?? 0);
    const recent = series.slice(8).reduce((a, b) => a + b, 0);
    const before = series.slice(0, 8).reduce((a, b) => a + b, 0) / 2;
    if (recent < MIN_RISING || recent < before * 1.25) continue;
    out.push({
      slug,
      name: t.name,
      recent,
      change: before >= min ? Math.round(((recent - before) / before) * 100) : null,
      spark: series.map((n) => (n >= min ? n : null)),
      score: recent / (before + 10),
    });
  }
  return out
    .sort((a, b) => b.score - a.score || b.recent - a.recent)
    .slice(0, limit)
    .map(({ score: _score, recent: _recent, ...r }) => r);
}
