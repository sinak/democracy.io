// Shared by the /admin/sends loader and page: the time ranges, and grouping the
// loader's UTC hours into bars in the viewer's own time zone.

export const SEND_RANGES = {
  "24h": { hours: 24, label: "24 hours", grain: "hour" },
  "7d": { hours: 24 * 7, label: "7 days", grain: "4 hours" },
  "30d": { hours: 24 * 30, label: "30 days", grain: "day" },
  "90d": { hours: 24 * 90, label: "90 days", grain: "week" },
} as const;
/** A queued delivery older than this should have been retried by now. */
export const STUCK_AFTER_MINUTES = 30;

export type SendRange = keyof typeof SEND_RANGES;
type Grain = (typeof SEND_RANGES)[SendRange]["grain"];

export interface Counts {
  delivered: number;
  failed: number;
  waiting: number;
}
export interface Bucket extends Counts {
  key: string;
  /** Full label for the readout and table, e.g. "Thu, Dec 11, 4–8 PM". */
  label: string;
  /** Short axis label, or null when this bar gets none. */
  tick: string | null;
}

interface Local {
  y: number;
  m: number;
  d: number;
  h: number;
}

function localParts(fmt: Intl.DateTimeFormat, ms: number): Local {
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date(ms))) p[part.type] = part.value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24 };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** A local calendar date, as a UTC Date so day arithmetic ignores DST. */
const asDate = (l: Pick<Local, "y" | "m" | "d">) => new Date(Date.UTC(l.y, l.m - 1, l.d));
const dayLabel = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
const hourLabel = (h: number) => (h === 0 ? "12 AM" : h === 12 ? "12 PM" : h < 12 ? `${h} AM` : `${h - 12} PM`);
const span = (a: number, b: number) => {
  // "4–8 PM", "10 AM–2 PM", "8 PM–12 AM"
  const A = hourLabel(a);
  const B = hourLabel(b % 24);
  return A.slice(-2) === B.slice(-2) ? `${A.slice(0, -3)}–${B}` : `${A}–${B}`;
};

function bucketOf(grain: Grain, l: Local): { key: string; label: string; date: Date; h: number } {
  const date = asDate(l);
  const day = `${DAYS[date.getUTCDay()]}, ${dayLabel(date)}`;
  if (grain === "hour") return { key: `${date.toISOString().slice(0, 10)}T${l.h}`, label: `${day}, ${span(l.h, l.h + 1)}`, date, h: l.h };
  if (grain === "4 hours") {
    const h = l.h - (l.h % 4);
    return { key: `${date.toISOString().slice(0, 10)}T${h}`, label: `${day}, ${span(h, h + 4)}`, date, h };
  }
  if (grain === "day") return { key: date.toISOString().slice(0, 10), label: day, date, h: 0 };
  // Weeks start on Monday.
  const monday = new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * 86400_000);
  return { key: monday.toISOString().slice(0, 10), label: `Week of ${dayLabel(monday)}`, date: monday, h: 0 };
}

/**
 * Groups UTC hours ("2026-12-11T17") into bars in `timeZone`, with an empty bar for
 * every period in the range so gaps show as gaps.
 */
export function bucketHours(rows: Array<Counts & { hour: string }>, opts: { range: SendRange; since: string; until: string; timeZone: string }): Bucket[] {
  const grain = SEND_RANGES[opts.range].grain;
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: opts.timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23" });
  } catch {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23" });
  }
  const byHour = new Map(rows.map((r) => [r.hour, r]));
  const out: Bucket[] = [];
  const index = new Map<string, Bucket>();
  const start = Math.floor(Date.parse(opts.since) / 3600_000) * 3600_000;
  const end = Date.parse(opts.until);
  for (let ms = start; ms <= end; ms += 3600_000) {
    const b = bucketOf(grain, localParts(fmt, ms));
    let bar = index.get(b.key);
    if (!bar) {
      bar = { key: b.key, label: b.label, tick: tickFor(grain, b.date, b.h, out.length), delivered: 0, failed: 0, waiting: 0 };
      index.set(b.key, bar);
      out.push(bar);
    }
    const row = byHour.get(new Date(ms).toISOString().slice(0, 13));
    if (row) {
      bar.delivered += row.delivered;
      bar.failed += row.failed;
      bar.waiting += row.waiting;
    }
  }
  return out;
}

function tickFor(grain: Grain, date: Date, h: number, i: number): string | null {
  if (grain === "hour") return h % 6 === 0 ? (h === 0 ? DAYS[date.getUTCDay()] : hourLabel(h)) : null;
  if (grain === "4 hours") return h === 0 ? DAYS[date.getUTCDay()] : null;
  if (grain === "day") return i % 7 === 0 ? dayLabel(date) : null;
  return i % 3 === 0 ? dayLabel(date) : null;
}

/** "93%", or "–" when nothing settled. Rounds down so 99.6% of a bad day doesn't read as 100%. */
export function deliveredPct(c: { delivered: number; failed: number }): string {
  const settled = c.delivered + c.failed;
  if (!settled) return "–";
  return `${Math.floor((c.delivered / settled) * 100)}%`;
}
