// A campaign's end time: the organizer picks a date and time in a time zone (often a
// committee deadline in Washington), we store it as UTC, and show it back in that zone.
// Shared by the form (client) and the server.

export const DEFAULT_END_TZ = "America/New_York";

/** The zones the form offers. A browser in another valid zone gets its own added. */
export const END_TIME_ZONES: Array<{ id: string; label: string }> = [
  { id: "America/New_York", label: "Eastern" },
  { id: "America/Chicago", label: "Central" },
  { id: "America/Denver", label: "Mountain" },
  { id: "America/Phoenix", label: "Arizona" },
  { id: "America/Los_Angeles", label: "Pacific" },
  { id: "America/Anchorage", label: "Alaska" },
  { id: "Pacific/Honolulu", label: "Hawaii" },
];

export function validTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Milliseconds the zone is ahead of UTC at this instant. */
function offsetAt(utcMs: number, tz: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(utcMs))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

const DAY = 86_400_000;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** "2026-12-18T17:00" in a zone, as a UTC ISO string; null if it isn't a real date and time. */
export function zonedToUtc(local: string, tz: string): string | null {
  const m = LOCAL.exec(local.trim());
  if (!m || !validTimeZone(tz)) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  if (new Date(wall).getUTCDate() !== d) return null;
  // The zone's offset a day either side covers any daylight saving change. A wall time that
  // happens twice (clocks going back) takes the first; one that never happens (clocks going
  // forward) isn't a real time there.
  const offsets = [...new Set([offsetAt(wall - DAY, tz), offsetAt(wall + DAY, tz)])];
  const valid = offsets.map((o) => wall - o).filter((utc) => offsetAt(utc, tz) === wall - utc);
  if (!valid.length) return null;
  return new Date(Math.min(...valid)).toISOString();
}

/** A stored UTC time as the form's "YYYY-MM-DDTHH:MM" in the zone. */
export function utcToZonedInput(iso: string, tz: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || !validTimeZone(tz)) return "";
  return new Date(ms + offsetAt(ms, tz)).toISOString().slice(0, 16);
}

/** "Thursday, Dec 18 at 5:00 PM EST": how the page shows an end time. */
export function formatEnd(iso: string, tz: string | null | undefined, { weekday = true }: { weekday?: boolean } = {}): string {
  const zone = tz && validTimeZone(tz) ? tz : DEFAULT_END_TZ;
  const d = new Date(iso);
  const year = (t: Date) => new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric" }).format(t);
  const sameYear = year(d) === year(new Date());
  const date = new Intl.DateTimeFormat("en-US", { timeZone: zone, ...(weekday ? { weekday: "long" } : {}), month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }).format(d);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(d);
  return `${date} at ${time}`;
}

/** Whether a campaign's end time has passed. */
export function hasEnded(endsAt: string | null | undefined, now: number = Date.now()): boolean {
  return Boolean(endsAt) && Date.parse(endsAt!) <= now;
}
