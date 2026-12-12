// Numbers for /admin/sends: are people's messages reaching Congress? Read-only queries
// over message_submissions (one row per office a message went to; a "send" is a
// batch_id, one person pressing Send). Test sends (subject "TEST - please ignore…")
// are left out unless asked for.
import { noFormOffice } from "@dio/core";
import { SEND_RANGES, STUCK_AFTER_MINUTES, type SendRange } from "./send-health";

export { SEND_RANGES, type SendRange };

const TEST_SUBJECT = "TEST - please ignore%";
const RECENT_LIMIT = 50;

// Legacy rows can say "Error" or "Success"; the new site writes lower case.
const STATUS = "lower(delivery_status)";
const OK = `${STATUS} = 'success'`;
const ERR = `${STATUS} = 'error'`;
const QUEUED = `${STATUS} = 'queued'`;
const CAPTCHA = `${STATUS} = 'captcha_needed'`;

export interface Totals {
  messages: number;
  sends: number;
  /** Distinct hashed network addresses: close to a count of people. */
  people: number;
  /** Rows with no network hash (sends from the old site), so `people` misses them. */
  noHash: number;
  delivered: number;
  failed: number;
  /** Failures to offices that have no contact form at all: expected, not a bug. */
  failedNoForm: number;
  queued: number;
  stuck: number;
  captcha: number;
}

export interface HourRow {
  /** UTC hour, "2026-12-11T17". */
  hour: string;
  delivered: number;
  failed: number;
  waiting: number;
}

export interface OfficeRow {
  bioguideId: string;
  name: string;
  messages: number;
  delivered: number;
  failed: number;
  waiting: number;
  /** Most common failure reason, as a readable label. */
  topReason: string;
  /** Set when the office is on our no-contact-form list. */
  noForm: boolean;
  issue: number | null;
}

export interface ReasonRow {
  label: string;
  /** The raw error text, when it says more than the label. */
  raw: string | null;
  count: number;
  offices: string[];
  /** Count of distinct offices (offices[] is capped). */
  officeCount: number;
}

export interface SourceRow {
  source: string;
  sends: number;
  messages: number;
  delivered: number;
  failed: number;
}

export interface FailedRow {
  id: string;
  at: string;
  bioguideId: string;
  name: string;
  reason: string;
  raw: string | null;
  topic: string | null;
  source: string;
  place: string | null;
  /** The other offices in the same send, and how many of them got it. */
  others: number;
  othersDelivered: number;
}

export interface SendHealth {
  range: SendRange;
  includeTests: boolean;
  since: string;
  until: string;
  totals: Totals;
  previous: { delivered: number; failed: number };
  hours: HourRow[];
  offices: OfficeRow[];
  reasons: ReasonRow[];
  sources: SourceRow[];
  recent: FailedRow[];
}

/** Turns stored delivery errors into something a person can scan. Unknown text passes through. */
export function reasonLabel(raw: string | null | undefined): string {
  const e = (raw ?? "").trim();
  if (!e) return "No reason recorded";
  if (e === "no_contact_form") return "Office has no contact form";
  if (e === "captcha_after_retry") return "Office asked for a CAPTCHA again after it was solved";
  if (/error has occurred while filling out the remote form/i.test(e)) return "Couldn't fill in the office's form";
  const missing = e.match(/missing parameters?\s*\(([^)]*)\)/i);
  if (missing) {
    const fields = missing[1].replace(/\$/g, "").trim();
    return fields.toUpperCase() === "TOPIC" ? "No topic was sent for an office that needs one" : `Missing fields: ${fields}`;
  }
  if (/relay|ECONNREFUSED|fetch failed|timed? ?out|timeout|50[234]/i.test(e)) return "Couldn't reach the sending service";
  if (/^error$/i.test(e)) return "The office's form returned a bare error";
  return e.length > 140 ? `${e.slice(0, 137)}…` : e;
}

export function sourceLabel(endpoint: string | null | undefined): string {
  const e = endpoint ?? "";
  if (e.startsWith("/write")) return "Democracy.io";
  if (e.startsWith("/embed")) return "Embedded forms";
  if (e.startsWith("/mcp")) return "AI assistants";
  return "Old site";
}

const SOURCE_SQL = `CASE WHEN endpoint LIKE '/write%' THEN 'Democracy.io' WHEN endpoint LIKE '/embed%' THEN 'Embedded forms' WHEN endpoint LIKE '/mcp%' THEN 'AI assistants' ELSE 'Old site' END`;

export function parseRange(value: string | null): SendRange {
  return value && value in SEND_RANGES ? (value as SendRange) : "7d";
}

export async function sendHealth(
  db: D1Database,
  opts: { range: SendRange; includeTests?: boolean; now?: number; issues?: Map<string, number> },
): Promise<SendHealth> {
  const now = opts.now ?? Date.now();
  const hours = SEND_RANGES[opts.range].hours;
  const until = new Date(now).toISOString();
  const since = new Date(now - hours * 3600_000).toISOString();
  const prevSince = new Date(now - 2 * hours * 3600_000).toISOString();
  const stuckBefore = new Date(now - STUCK_AFTER_MINUTES * 60_000).toISOString();
  const tests = (m = "") => (opts.includeTests ? "" : ` AND ${m}subject NOT LIKE '${TEST_SUBJECT}'`);
  const where = (m = "") => `${m}submitted_at >= ?1 AND ${m}submitted_at <= ?2${tests(m)}`;
  const inRange = where();

  const [totals, previous, hourly, offices, officeReasons, reasons, sources, recent] = await db.batch([
    db
      .prepare(
        `SELECT count(*) AS messages, count(DISTINCT batch_id) AS sends, count(DISTINCT request_ip_hash) AS people,
           sum(request_ip_hash IS NULL) AS noHash, sum(${OK}) AS delivered, sum(${ERR}) AS failed,
           sum(${ERR} AND delivery_error = 'no_contact_form') AS failedNoForm,
           sum(${QUEUED}) AS queued, sum(${QUEUED} AND submitted_at < ?3) AS stuck, sum(${CAPTCHA}) AS captcha
         FROM message_submissions WHERE ${inRange}`,
      )
      .bind(since, until, stuckBefore),
    db
      .prepare(`SELECT sum(${OK}) AS delivered, sum(${ERR}) AS failed FROM message_submissions WHERE submitted_at >= ?1 AND submitted_at < ?2${tests()}`)
      .bind(prevSince, since),
    db
      .prepare(
        `SELECT substr(submitted_at, 1, 13) AS hour, sum(${OK}) AS delivered, sum(${ERR}) AS failed, sum(${QUEUED} OR ${CAPTCHA}) AS waiting
         FROM message_submissions WHERE ${inRange} GROUP BY 1 ORDER BY 1`,
      )
      .bind(since, until),
    // Every office with at least one failure, worst first.
    db
      .prepare(
        `SELECT bioguide_id AS bioguideId, max(recipient_name) AS name, count(*) AS messages, sum(${OK}) AS delivered,
           sum(${ERR}) AS failed, sum(${QUEUED} OR ${CAPTCHA}) AS waiting
         FROM message_submissions WHERE ${inRange} GROUP BY bioguide_id HAVING failed > 0
         ORDER BY failed DESC, (failed * 1.0 / messages) DESC, name LIMIT 100`,
      )
      .bind(since, until),
    db
      .prepare(
        `SELECT bioguide_id AS bioguideId, delivery_error AS raw, count(*) AS n
         FROM message_submissions WHERE ${inRange} AND ${ERR} GROUP BY 1, 2 ORDER BY 1, n DESC`,
      )
      .bind(since, until),
    db
      .prepare(
        `SELECT delivery_error AS raw, count(*) AS n, count(DISTINCT bioguide_id) AS officeCount,
           group_concat(DISTINCT coalesce(recipient_name, bioguide_id)) AS offices
         FROM message_submissions WHERE ${inRange} AND ${ERR} GROUP BY 1 ORDER BY n DESC LIMIT 60`,
      )
      .bind(since, until),
    db
      .prepare(
        `SELECT ${SOURCE_SQL} AS source, count(DISTINCT batch_id) AS sends, count(*) AS messages, sum(${OK}) AS delivered, sum(${ERR}) AS failed
         FROM message_submissions WHERE ${inRange} GROUP BY 1 ORDER BY messages DESC`,
      )
      .bind(since, until),
    db
      .prepare(
        `SELECT m.id, m.submitted_at AS at, m.bioguide_id AS bioguideId, coalesce(m.recipient_name, m.bioguide_id) AS name,
           m.delivery_error AS raw, m.topic, m.endpoint, m.state_abbreviation AS state, m.district,
           (SELECT count(*) FROM message_submissions b WHERE b.batch_id = m.batch_id AND b.id != m.id) AS others,
           (SELECT count(*) FROM message_submissions b WHERE b.batch_id = m.batch_id AND b.id != m.id AND lower(b.delivery_status) = 'success') AS othersDelivered
         FROM message_submissions m WHERE ${where("m.")}
           AND lower(m.delivery_status) = 'error' ORDER BY m.submitted_at DESC LIMIT ${RECENT_LIMIT}`,
      )
      .bind(since, until),
  ]);

  const t = (totals.results[0] ?? {}) as Record<string, number | null>;
  const p = (previous.results[0] ?? {}) as Record<string, number | null>;
  const num = (v: unknown) => Number(v ?? 0);

  // Most common reason per office (rows come sorted by office, then count).
  const topReason = new Map<string, string>();
  for (const r of officeReasons.results as Array<{ bioguideId: string; raw: string | null }>) {
    if (!topReason.has(r.bioguideId)) topReason.set(r.bioguideId, reasonLabel(r.raw));
  }

  // Several raw texts can share a label ("Couldn't reach the sending service"); merge them.
  const byLabel = new Map<string, ReasonRow & { officeSet: Set<string> }>();
  for (const r of reasons.results as Array<{ raw: string | null; n: number; officeCount: number; offices: string | null }>) {
    const label = reasonLabel(r.raw);
    const names = (r.offices ?? "").split(",").filter(Boolean);
    const row = byLabel.get(label);
    if (row) {
      row.count += r.n;
      names.forEach((o) => row.officeSet.add(o));
      row.raw = row.raw && r.raw && row.raw !== r.raw ? null : row.raw;
    } else {
      const raw = r.raw && r.raw.trim() !== label ? r.raw.trim().slice(0, 300) : null;
      byLabel.set(label, { label, raw, count: r.n, offices: [], officeCount: 0, officeSet: new Set(names) });
    }
  }
  const reasonRows = [...byLabel.values()]
    .map(({ officeSet, ...r }) => ({ ...r, offices: [...officeSet].slice(0, 12), officeCount: officeSet.size }))
    .sort((a, b) => b.count - a.count);

  return {
    range: opts.range,
    includeTests: Boolean(opts.includeTests),
    since,
    until,
    totals: {
      messages: num(t.messages),
      sends: num(t.sends),
      people: num(t.people),
      noHash: num(t.noHash),
      delivered: num(t.delivered),
      failed: num(t.failed),
      failedNoForm: num(t.failedNoForm),
      queued: num(t.queued),
      stuck: num(t.stuck),
      captcha: num(t.captcha),
    },
    previous: { delivered: num(p.delivered), failed: num(p.failed) },
    hours: (hourly.results as unknown as HourRow[]).map((h) => ({ hour: h.hour, delivered: num(h.delivered), failed: num(h.failed), waiting: num(h.waiting) })),
    offices: (offices.results as unknown as OfficeRow[]).map((o) => ({
      bioguideId: o.bioguideId,
      name: o.name ?? o.bioguideId,
      messages: num(o.messages),
      delivered: num(o.delivered),
      failed: num(o.failed),
      waiting: num(o.waiting),
      topReason: topReason.get(o.bioguideId) ?? "No reason recorded",
      noForm: Boolean(noFormOffice(o.bioguideId)),
      issue: opts.issues?.get(o.bioguideId) ?? null,
    })),
    reasons: reasonRows,
    sources: (sources.results as unknown as SourceRow[]).map((s) => ({
      source: s.source,
      sends: num(s.sends),
      messages: num(s.messages),
      delivered: num(s.delivered),
      failed: num(s.failed),
    })),
    recent: (
      recent.results as Array<{
        id: string;
        at: string;
        bioguideId: string;
        name: string;
        raw: string | null;
        topic: string | null;
        endpoint: string | null;
        state: string | null;
        district: string | null;
        others: number;
        othersDelivered: number;
      }>
    ).map((r) => {
      const label = reasonLabel(r.raw);
      return {
        id: r.id,
        at: r.at,
        bioguideId: r.bioguideId,
        name: r.name,
        reason: label,
        raw: r.raw && r.raw.trim() !== label ? r.raw.trim().slice(0, 300) : null,
        topic: r.topic || null,
        source: sourceLabel(r.endpoint),
        place: r.state ? `${r.state}${r.district ? `-${r.district}` : ""}` : null,
        others: num(r.others),
        othersDelivered: num(r.othersDelivered),
      };
    }),
  };
}
