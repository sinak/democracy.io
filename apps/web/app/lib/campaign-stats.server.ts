// What a campaign's organizer sees about its results (routes/campaign-stats.tsx): totals,
// sends per day, and counts by state (Senate) and House district. Counts only: never a
// name, email, street address or a single send's time, so organizers can't tell who wrote.
import { stateByCode } from "@dio/core";
import { csvCell } from "./csv";
import { DEFAULT_END_TZ, validTimeZone } from "./campaign-end";
import { heldStatusSql } from "./held-letters.server";
import { CAPTCHA_GIVE_UP_HOURS } from "./send-health";

export type Grain = "day" | "week" | "month";

export interface CampaignStats {
  /** Sends that reached or are on their way to at least one office (one per send, however many offices it went to). */
  sends: number;
  personalization: { written: number; added: number; changed: number; edited: number; unrecorded: number };
  /** Letters, one per office: delivered, on their way (queued, waiting on a CAPTCHA, held for a form fix), or not delivered. */
  delivered: number;
  onTheWay: number;
  failed: number;
  /** Sends per day, week or month (when the campaign has run a long time), empty ones as 0. */
  periods: Array<{ start: string; label: string; sends: number; current: boolean }>;
  grain: Grain;
  /** Every day from the first send, for the CSV (the chart groups long campaigns by week or month). */
  days: Array<{ day: string; sends: number }>;
  /** The zone periods are counted in. */
  timeZone: string;
  states: Array<{ state: string; name: string; sends: number; senateLetters: number }>;
  /** Empty when no letter went to a House office (a Senate-only campaign). */
  districts: Array<{ district: string; representative: string | null; sends: number; houseLetters: number }>;
  /** Whether any letter went to a senator, so a House-only campaign has no column of zeros. */
  senate: boolean;
}

export function districtCode(state: string, district: string | null): string {
  const d = (district ?? "").replace(/^0+(?=\d)/, "");
  return `${state}-${!d || d === "0" || d.toUpperCase() === "AL" ? "AL" : d}`;
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();
/** YYYY-MM-DD in a zone. */
function dayIn(ms: number, tz: string): string {
  let f = dayFormats.get(tz);
  if (!f) dayFormats.set(tz, (f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })));
  return f.format(new Date(ms));
}

const noon = (ymd: string) => new Date(`${ymd}T12:00:00Z`);

function addDays(ymd: string, n: number): string {
  const d = noon(ymd);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The first day of the period a day falls in: itself, its week's Monday, or the 1st. */
function periodStart(ymd: string, grain: Grain): string {
  if (grain === "day") return ymd;
  if (grain === "month") return `${ymd.slice(0, 7)}-01`;
  return addDays(ymd, -((noon(ymd).getUTCDay() + 6) % 7));
}

function nextPeriod(ymd: string, grain: Grain): string {
  if (grain === "day") return addDays(ymd, 1);
  if (grain === "week") return addDays(ymd, 7);
  const d = noon(ymd);
  d.setUTCMonth(d.getUTCMonth() + 1, 1);
  return d.toISOString().slice(0, 10);
}

function periodLabel(ymd: string, grain: Grain): string {
  const fmt = (o: Intl.DateTimeFormatOptions) => noon(ymd).toLocaleDateString("en-US", { ...o, timeZone: "UTC" });
  if (grain === "month") return fmt({ month: "long", year: "numeric" });
  if (grain === "week") return `Week of ${fmt({ month: "short", day: "numeric", year: "numeric" })}`;
  return fmt({ weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

/**
 * Each office's letter as one outcome: delivered, waiting (queued, held for a form fix, or a
 * CAPTCHA from the last day) or failed. `cutoff` is the SQL parameter holding captchaCutoff().
 */
export function outcomeSql(m = "m.", cutoff = "?2"): string {
  return `CASE lower(${heldStatusSql(m)})
    WHEN 'success' THEN 'delivered'
    WHEN 'queued' THEN 'waiting'
    WHEN 'queued_an' THEN 'waiting'
    WHEN 'held' THEN 'waiting'
    WHEN 'captcha_needed' THEN CASE WHEN ${m}submitted_at >= ${cutoff} THEN 'waiting' ELSE 'failed' END
    ELSE 'failed' END`;
}

/** A CAPTCHA older than this was never solved. */
export function captchaCutoff(now: number = Date.now()): string {
  return new Date(now - CAPTCHA_GIVE_UP_HOURS * 3_600_000).toISOString();
}

export async function campaignStats(
  db: D1Database,
  c: { id: string; status?: string; ends_at: string | null; ends_tz: string | null; archived_at?: string | null },
  { now = Date.now() }: { now?: number } = {},
): Promise<CampaignStats> {
  const tz = c.ends_tz && validTimeZone(c.ends_tz) ? c.ends_tz : DEFAULT_END_TZ;
  const cutoff = captchaCutoff(now);
  const rows = `WITH r AS (
    SELECT m.batch_id, m.personalization, m.submitted_at, m.recipient_name, m.state_abbreviation AS state, m.district, ${outcomeSql()} AS outcome
    FROM message_submissions m WHERE m.campaign_id = ?1
  )`;
  // A send counts once wherever any of its letters is delivered or on its way.
  const sent = `SELECT batch_id, max(personalization) AS personalization, min(submitted_at) AS first, max(state) AS state, max(district) AS district FROM r WHERE outcome <> 'failed' GROUP BY batch_id`;
  const [byOffice, byPlace, byQuarter] = await db.batch([
    db.prepare(`${rows} SELECT recipient_name AS name, state, district, outcome, count(*) AS n FROM r GROUP BY recipient_name, state, district, outcome`).bind(c.id, cutoff),
    db.prepare(`${rows} SELECT state, district, personalization, count(*) AS sends FROM (${sent}) GROUP BY state, district, personalization`).bind(c.id, cutoff),
    // Quarter hours (UTC), so zones with half- and quarter-hour offsets still count days right.
    db
      .prepare(
        `${rows} SELECT substr(first, 1, 14) || printf('%02d', (CAST(substr(first, 15, 2) AS INTEGER) / 15) * 15) AS q, count(*) AS sends
         FROM (${sent}) GROUP BY q ORDER BY q`,
      )
      .bind(c.id, cutoff),
  ]);
  const offices = byOffice.results as Array<{ name: string | null; state: string | null; district: string | null; outcome: string; n: number }>;
  const places = byPlace.results as Array<{ state: string | null; district: string | null; personalization: "written" | "added" | "changed" | null; sends: number }>;
  const quarters = byQuarter.results as Array<{ q: string; sends: number }>;

  let delivered = 0;
  let onTheWay = 0;
  let failed = 0;
  const senate = new Map<string, number>();
  const house = new Map<string, number>();
  // Who represents each district, from any of its letters (even one that wasn't delivered).
  const reps = new Map<string, Set<string>>();
  let anySenate = false;
  let anyHouse = false;
  for (const o of offices) {
    if (o.outcome === "delivered") delivered += o.n;
    else if (o.outcome === "waiting") onTheWay += o.n;
    else failed += o.n;
    if (!o.state) continue;
    const counted = o.outcome !== "failed";
    if (o.name?.startsWith("Sen.")) {
      anySenate = true;
      if (counted) senate.set(o.state, (senate.get(o.state) ?? 0) + o.n);
    } else if (o.name?.startsWith("Rep.") || o.name?.startsWith("Del.") || o.name?.startsWith("Res. Comm.")) {
      anyHouse = true;
      const key = districtCode(o.state, o.district);
      // A seat that changed hands during the campaign lists both members.
      reps.set(key, (reps.get(key) ?? new Set()).add(o.name));
      if (counted) house.set(key, (house.get(key) ?? 0) + o.n);
    }
  }

  const stateSends = new Map<string, number>();
  const districtSends = new Map<string, number>();
  const personalization = { written: 0, added: 0, changed: 0, edited: 0, unrecorded: 0 };
  let sends = 0;
  for (const p of places) {
    sends += p.sends;
    personalization[p.personalization ?? "unrecorded"] += p.sends;
    if (!p.state) continue;
    stateSends.set(p.state, (stateSends.get(p.state) ?? 0) + p.sends);
    const key = districtCode(p.state, p.district);
    districtSends.set(key, (districtSends.get(key) ?? 0) + p.sends);
  }

  // Days in the campaign's zone, from the first send to today (or the day it ended).
  const perDay = new Map<string, number>();
  for (const q of quarters) {
    const ms = Date.parse(`${q.q}:00Z`);
    if (!Number.isFinite(ms)) continue;
    const day = dayIn(ms, tz);
    perDay.set(day, (perDay.get(day) ?? 0) + q.sends);
  }
  const periods: CampaignStats["periods"] = [];
  const days: CampaignStats["days"] = [];
  let grain: Grain = "day";
  if (perDay.size) {
    const ended = [c.ends_at, c.status === "archived" ? c.archived_at : null].map((t) => (t ? Date.parse(t) : NaN)).filter(Number.isFinite);
    const endMs = Math.min(now, ...ended);
    const today = dayIn(now, tz);
    const first = [...perDay.keys()].sort()[0];
    const last = [dayIn(endMs, tz), ...perDay.keys()].sort().at(-1)!;
    const span = (noon(last).getTime() - noon(first).getTime()) / 86_400_000;
    grain = span > 730 ? "month" : span > 92 ? "week" : "day";
    const per = new Map<string, number>();
    for (const [d, n] of perDay) per.set(periodStart(d, grain), (per.get(periodStart(d, grain)) ?? 0) + n);
    for (let d = first; d <= last; d = addDays(d, 1)) days.push({ day: d, sends: perDay.get(d) ?? 0 });
    for (let p = periodStart(first, grain); p <= last; p = nextPeriod(p, grain)) {
      const current = p <= today && today < nextPeriod(p, grain) && endMs === now;
      periods.push({ start: p, label: periodLabel(p, grain), sends: per.get(p) ?? 0, current });
    }
  }

  const states = [...new Set([...stateSends.keys(), ...senate.keys()])]
    .map((s) => ({ state: s, name: stateByCode(s)?.name ?? s, sends: stateSends.get(s) ?? 0, senateLetters: senate.get(s) ?? 0 }))
    .sort((a, b) => b.sends - a.sends || b.senateLetters - a.senateLetters || a.state.localeCompare(b.state));
  const districts = (anyHouse ? [...new Set([...districtSends.keys(), ...house.keys()])] : [])
    .map((d) => ({ district: d, representative: reps.has(d) ? [...reps.get(d)!].sort().join(" and ") : null, sends: districtSends.get(d) ?? 0, houseLetters: house.get(d) ?? 0 }))
    .sort((a, b) => b.sends - a.sends || b.houseLetters - a.houseLetters || a.district.localeCompare(b.district, "en", { numeric: true }));

  personalization.edited = personalization.added + personalization.changed;
  return { sends, personalization, delivered, onTheWay, failed, periods, grain, days, timeZone: tz, states, districts, senate: anySenate };
}

export function campaignStatsCsv(s: CampaignStats): string {
  const rows: Array<Array<string | number>> = [
    ["Totals"],
    ["Sends (each time someone wrote, if any office got it or will)", s.sends],
    ["Letters delivered", s.delivered],
    ["Letters on the way", s.onTheWay],
    ["Letters that didn't go through", s.failed],
    [],
    ["Sent as written", s.personalization.written],
    ["Edited", s.personalization.edited],
    ["Edited - added own words", s.personalization.added],
    ["Edited - changed campaign text or subject", s.personalization.changed],
    ["Not recorded", s.personalization.unrecorded],
    [],
    [`Day (${s.timeZone})`, "Sends"],
    ...s.days.map((d) => [d.day, d.sends]),
    [],
    s.senate ? ["State", "Sends", "Letters to senators (delivered or on the way)"] : ["State", "Sends"],
    ...s.states.map((r) => (s.senate ? [r.state, r.sends, r.senateLetters] : [r.state, r.sends])),
    ...(s.districts.length
      ? [[], ["District", "Representative", "Sends", "Letters to representative (delivered or on the way)"], ...s.districts.map((r) => [r.district, r.representative ?? "", r.sends, r.houseLetters])]
      : []),
  ];
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
