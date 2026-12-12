// Shared by the /admin/sends loader and page: the time ranges, and grouping the
// loader's UTC quarter hours into bars in the viewer's own time zone.

export const SEND_RANGES = {
  "24h": { hours: 24, label: "24 hours", grain: "hour" },
  "7d": { hours: 24 * 7, label: "7 days", grain: "4 hours" },
  "30d": { hours: 24 * 30, label: "30 days", grain: "day" },
  "90d": { hours: 24 * 90, label: "90 days", grain: "week" },
} as const;

/** A queued delivery older than this should have been retried by now. */
export const STUCK_AFTER_MINUTES = 30;
/**
 * After this, a CAPTCHA nobody finished counts as not delivered. A receipt link lasts
 * 6 hours (sent.tsx), but each try issues a fresh one, so allow a day.
 */
export const CAPTCHA_GIVE_UP_HOURS = 24;

export type SendRange = keyof typeof SEND_RANGES;
type Grain = (typeof SEND_RANGES)[SendRange]["grain"];

export interface Counts {
  delivered: number;
  failed: number;
  waiting: number;
  /** Old-site messages with no recorded outcome. */
  unknown?: number;
}
export interface Bucket extends Counts {
  unknown: number;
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
  /** Minutes past the hour (non-zero in :30 and :45 zones). */
  min: number;
  /** The zone's offset name at that instant, e.g. "GMT-8", so a repeated fall-back hour gets its own bar. */
  offset: string;
  abbr: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** A local calendar date, as a UTC Date so day arithmetic ignores DST. */
const asDate = (l: Pick<Local, "y" | "m" | "d">) => new Date(Date.UTC(l.y, l.m - 1, l.d));
const dayLabel = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
const hourLabel = (h: number) => (h % 24 === 0 ? "12 AM" : h === 12 ? "12 PM" : h < 12 ? `${h} AM` : `${h - 12} PM`);
/** "4–8 PM", "10 AM–2 PM", "8 PM–12 AM". */
function span(a: number, b: number) {
  const A = hourLabel(a);
  const B = hourLabel(b % 24);
  return A.slice(-2) === B.slice(-2) ? `${A.slice(0, -3)}–${B}` : `${A}–${B}`;
}

function formatter(timeZone: string) {
  const opts = { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" } as const;
  try {
    return {
      parts: new Intl.DateTimeFormat("en-US", { ...opts, timeZone, timeZoneName: "longOffset" }),
      abbr: new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }),
    };
  } catch {
    return {
      parts: new Intl.DateTimeFormat("en-US", { ...opts, timeZone: "UTC", timeZoneName: "longOffset" }),
      abbr: new Intl.DateTimeFormat("en-US", { timeZone: "UTC", timeZoneName: "short" }),
    };
  }
}

function localParts(f: ReturnType<typeof formatter>, ms: number): Local {
  const p: Record<string, string> = {};
  for (const part of f.parts.formatToParts(new Date(ms))) p[part.type] = part.value;
  const abbr = f.abbr.formatToParts(new Date(ms)).find((x) => x.type === "timeZoneName")?.value ?? "";
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, min: +p.minute, offset: p.timeZoneName ?? "", abbr };
}

function bucketOf(grain: Grain, l: Local): { key: string; label: string; date: Date; h: number } {
  const date = asDate(l);
  const iso = date.toISOString().slice(0, 10);
  const day = `${DAYS[date.getUTCDay()]}, ${dayLabel(date)}`;
  if (grain === "hour") return { key: `${iso}T${l.h}${l.offset}`, label: `${day}, ${span(l.h, l.h + 1)}`, date, h: l.h };
  if (grain === "4 hours") {
    const h = l.h - (l.h % 4);
    return { key: `${iso}T${h}`, label: `${day}, ${span(h, h + 4)}`, date, h };
  }
  if (grain === "day") return { key: iso, label: day, date, h: 0 };
  // Weeks start on Monday.
  const monday = new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * 86400_000);
  return { key: monday.toISOString().slice(0, 10), label: `Week of ${dayLabel(monday)}`, date: monday, h: 0 };
}

const SLOT = 15 * 60_000;
/** "2026-12-11T17:45" for the UTC quarter hour holding ms. */
export const slotKey = (ms: number) => new Date(Math.floor(ms / SLOT) * SLOT).toISOString().slice(0, 16);

/**
 * Groups UTC quarter hours ("2026-12-11T17:45") into bars in `timeZone`, with an empty
 * bar for every period in the range so gaps show as gaps. Quarter hours keep local
 * midnight exact in :30 and :45 zones too.
 */
export function bucketSlots(rows: Array<Counts & { slot: string }>, opts: { range: SendRange; since: string; until: string; timeZone: string }): Bucket[] {
  const grain = SEND_RANGES[opts.range].grain;
  const f = formatter(opts.timeZone);
  const bySlot = new Map(rows.map((r) => [r.slot, r]));
  const out: Bucket[] = [];
  const index = new Map<string, Bucket>();
  const end = Date.parse(opts.until);
  const repeated = new Set<string>();
  for (let ms = Math.floor(Date.parse(opts.since) / SLOT) * SLOT; ms <= end; ms += SLOT) {
    const l = localParts(f, ms);
    const b = bucketOf(grain, l);
    let bar = index.get(b.key);
    if (!bar) {
      // The fall-back hour happens twice: tell the two bars apart by zone name.
      const dup = repeated.has(b.label);
      repeated.add(b.label);
      bar = {
        key: b.key,
        label: dup ? `${b.label} ${l.abbr}` : b.label,
        tick: tickFor(grain, b.date, b.h, out.length),
        delivered: 0,
        failed: 0,
        waiting: 0,
        unknown: 0,
      };
      index.set(b.key, bar);
      out.push(bar);
    }
    const row = bySlot.get(slotKey(ms));
    if (row) {
      bar.delivered += row.delivered;
      bar.failed += row.failed;
      bar.waiting += row.waiting;
      bar.unknown += row.unknown ?? 0;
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

/** "93%", or "–" when nothing finished. Rounds down so 99.6% of a bad day doesn't read as 100%. */
export function deliveredPct(c: { delivered: number; failed: number }): string {
  const settled = c.delivered + c.failed;
  if (!settled) return "–";
  return `${Math.floor((c.delivered * 100) / settled)}%`;
}

export type Tone = "none" | "good" | "ok" | "bad";

/**
 * The headline's verdict. Stuck retries are an outage whatever the delivered share
 * says. Failures to offices with no usable form are expected, so they're left out of
 * the failure rate on both sides; CAPTCHAs nobody finished count against it.
 */
export function verdict(t: { delivered: number; failed: number; failedNoForm: number; stuck: number; unsolved: number }): { tone: Tone; text: string } {
  if (t.stuck > 0) return { tone: "bad", text: `${t.stuck.toLocaleString("en-US")} stuck in the retry queue` };
  const bad = t.failed - t.failedNoForm + t.unsolved;
  const attempts = t.delivered + bad;
  if (!attempts) return t.failed ? { tone: "good", text: "Only offices with no usable form failed" } : { tone: "none", text: "" };
  if (bad <= 0) return { tone: "good", text: t.failed ? "Delivered, apart from offices with no usable form" : "All delivered" };
  const share = bad / attempts;
  if (share >= 0.05) return { tone: "bad", text: share >= 0.1 ? "More than 1 in 10 not getting through" : "More than 1 in 20 not getting through" };
  return { tone: "ok", text: "A few not getting through" };
}
