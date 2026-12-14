// What a campaign's organizer sees about its results (routes/campaign-stats.tsx): totals,
// sends per day, and counts by state (Senate) and House district. Counts only: never a
// name, email, street address or a single send's time, so organizers can't tell who wrote.
import { stateByCode } from "@dio/core";
import { DEFAULT_END_TZ, validTimeZone } from "./campaign-end";
import { heldStatusSql } from "./held-letters.server";

export interface CampaignStats {
  /** People who wrote (one per send, however many offices it went to). */
  people: number;
  /** Letters, one per office: delivered, on their way (queued, CAPTCHA, held for a form fix), or not delivered. */
  delivered: number;
  onTheWay: number;
  failed: number;
  days: Array<{ day: string; label: string; people: number }>;
  /** The zone days are counted in. */
  timeZone: string;
  states: Array<{ state: string; name: string; people: number; senateLetters: number }>;
  districts: Array<{ district: string; representative: string | null; people: number; houseLetters: number }>;
}

const SENT = new Set(["success", "queued", "captcha_needed", "held"]);

export function districtCode(state: string, district: string | null): string {
  const d = (district ?? "").replace(/^0+(?=\d)/, "");
  return `${state}-${!d || d === "0" || d.toUpperCase() === "AL" ? "AL" : d}`;
}

/** YYYY-MM-DD in a zone. */
function dayIn(ms: number, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

function dayLabel(ymd: string): string {
  return new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function nextDay(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export async function campaignStats(
  db: D1Database,
  c: { id: string; ends_at: string | null; ends_tz: string | null },
  { now = Date.now() }: { now?: number } = {},
): Promise<CampaignStats> {
  const tz = c.ends_tz && validTimeZone(c.ends_tz) ? c.ends_tz : DEFAULT_END_TZ;
  const [byOffice, byPlace, byHour] = await db.batch([
    db
      .prepare(
        `SELECT recipient_name AS name, state_abbreviation AS state, district, ${heldStatusSql("m.")} AS status, count(*) AS n
         FROM message_submissions m WHERE campaign_id = ?
         GROUP BY bioguide_id, recipient_name, state_abbreviation, district, status`,
      )
      .bind(c.id),
    db
      .prepare(
        `SELECT state_abbreviation AS state, district, count(DISTINCT batch_id) AS people
         FROM message_submissions WHERE campaign_id = ? AND lower(delivery_status) <> 'error'
         GROUP BY state_abbreviation, district`,
      )
      .bind(c.id),
    // Each send counted once, in the hour it started (a send to three offices takes a few seconds).
    db
      .prepare(
        `SELECT substr(first, 1, 13) AS hour, count(*) AS people FROM (
           SELECT batch_id, min(submitted_at) AS first FROM message_submissions
           WHERE campaign_id = ? AND lower(delivery_status) <> 'error' GROUP BY batch_id
         ) GROUP BY hour ORDER BY hour`,
      )
      .bind(c.id),
  ]);
  const offices = byOffice.results as Array<{ name: string | null; state: string | null; district: string | null; status: string; n: number }>;
  const places = byPlace.results as Array<{ state: string | null; district: string | null; people: number }>;
  const hours = byHour.results as Array<{ hour: string; people: number }>;

  let delivered = 0;
  let onTheWay = 0;
  let failed = 0;
  const senate = new Map<string, number>();
  const house = new Map<string, { letters: number; rep: string | null }>();
  for (const o of offices) {
    if (o.status === "success") delivered += o.n;
    else if (SENT.has(o.status)) onTheWay += o.n;
    else failed += o.n;
    if (!SENT.has(o.status) || !o.state) continue;
    if (o.name?.startsWith("Sen.")) senate.set(o.state, (senate.get(o.state) ?? 0) + o.n);
    else if (o.name?.startsWith("Rep.")) {
      const key = districtCode(o.state, o.district);
      const cur = house.get(key) ?? { letters: 0, rep: null };
      house.set(key, { letters: cur.letters + o.n, rep: cur.rep ?? o.name });
    }
  }

  const statePeople = new Map<string, number>();
  const districtPeople = new Map<string, number>();
  let people = 0;
  for (const p of places) {
    people += p.people;
    if (!p.state) continue;
    statePeople.set(p.state, (statePeople.get(p.state) ?? 0) + p.people);
    const key = districtCode(p.state, p.district);
    districtPeople.set(key, (districtPeople.get(key) ?? 0) + p.people);
  }

  // Days in the campaign's zone, from the first send to today (or the end date), with empty days as 0.
  const perDay = new Map<string, number>();
  for (const h of hours) {
    const ms = Date.parse(`${h.hour}:00:00Z`);
    if (!Number.isFinite(ms)) continue;
    const day = dayIn(ms, tz);
    perDay.set(day, (perDay.get(day) ?? 0) + h.people);
  }
  const days: CampaignStats["days"] = [];
  if (perDay.size) {
    const first = [...perDay.keys()].sort()[0];
    const endMs = c.ends_at ? Math.min(now, Date.parse(c.ends_at)) : now;
    const last = [dayIn(endMs, tz), ...perDay.keys()].sort().at(-1)!;
    for (let d = first, i = 0; d <= last && i < 800; d = nextDay(d), i++) days.push({ day: d, label: dayLabel(d), people: perDay.get(d) ?? 0 });
  }

  const states = [...new Set([...statePeople.keys(), ...senate.keys()])]
    .map((s) => ({ state: s, name: stateByCode(s)?.name ?? s, people: statePeople.get(s) ?? 0, senateLetters: senate.get(s) ?? 0 }))
    .sort((a, b) => b.people - a.people || b.senateLetters - a.senateLetters || a.state.localeCompare(b.state));
  const districts = [...new Set([...districtPeople.keys(), ...house.keys()])]
    .map((d) => ({ district: d, representative: house.get(d)?.rep ?? null, people: districtPeople.get(d) ?? 0, houseLetters: house.get(d)?.letters ?? 0 }))
    .sort((a, b) => b.people - a.people || b.houseLetters - a.houseLetters || a.district.localeCompare(b.district, "en", { numeric: true }));

  return { people, delivered, onTheWay, failed, days, timeZone: tz, states, districts };
}
