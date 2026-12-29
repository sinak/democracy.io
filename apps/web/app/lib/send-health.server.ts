// Numbers for /admin/sends: are people's messages reaching Congress? Read-only queries
// over message_submissions (one row per office a message went to; a "send" is a
// batch_id, one person pressing Send). Test sends (subject "TEST - please ignore…")
// are left out unless asked for.
//
// Privacy: office forms can echo what someone typed back in their error text, so
// errors leave here as fixed categories and details rebuilt by safeDetail().
import { noFormLabel, noFormOffice } from "@dio/core";
import { NOT_SENT } from "./message-copy";
import { phantomReason } from "./phantom-error";
import { CAPTCHA_GIVE_UP_HOURS, SEND_RANGES, STUCK_AFTER_MINUTES, type SendRange } from "./send-health";

export { SEND_RANGES, type SendRange };

export const TEST_SUBJECT = "TEST - please ignore%";
const RECENT_LIMIT = 50;
const OFFICE_LIMIT = 100;
const FAILED = "lower(delivery_status) IN ('error', 'failed', 'failure')";

/**
 * Every stored status, sorted into one outcome. The old site also wrote "failed",
 * "failure", "submitted" and "unknown", and capitalized some. A CAPTCHA nobody solved
 * for a day (?3 is that cutoff; each try gives a fresh 6-hour receipt, so 6 hours isn't enough) is "unsolved", not waiting.
 */
const OUTCOME = `CASE
  WHEN lower(delivery_status) = 'success' THEN 'delivered'
  WHEN ${FAILED} THEN 'failed'
  WHEN lower(delivery_status) IN ('queued', 'queued_an') THEN 'waiting'
  WHEN lower(delivery_status) = 'captcha_needed' AND NOT (endpoint LIKE '/write%' OR endpoint LIKE '/embed%' OR endpoint LIKE '/mcp%') THEN 'unknown'
  WHEN lower(delivery_status) = 'captcha_needed' AND submitted_at >= ?3 THEN 'waiting'
  WHEN lower(delivery_status) = 'captcha_needed' THEN 'unsolved'
  ELSE 'unknown' END`;

/** Failure categories; REASONS below holds their labels. */
export const CATEGORY = `CASE
  WHEN delivery_error IS NULL OR trim(delivery_error) = '' THEN 'none'
  WHEN delivery_error = 'no_contact_form' THEN 'no_form'
  WHEN delivery_error = 'captcha_after_retry' THEN 'captcha_retry'
  WHEN delivery_error = 'captcha_required' THEN 'captcha_required'
  WHEN delivery_error = 'bot_wall' THEN 'bot_wall'
  WHEN delivery_error = 'cwc_refused' THEN 'cwc_refused'
  WHEN delivery_error GLOB 'over_limit ($*)' THEN 'over_limit'
  WHEN delivery_error = 'no_form_definition' THEN 'no_form_definition'
  WHEN delivery_error = 'submitted_unconfirmed' THEN 'submitted_unconfirmed'
  WHEN lower(delivery_error) LIKE 'sender %' THEN 'relay'
  WHEN instr(lower(delivery_error), 'captcha') > 0 THEN 'captcha_failed'
  WHEN instr(lower(delivery_error), 'error has occurred while filling out the remote form') > 0 THEN 'form_fill'
  WHEN lower(delivery_error) LIKE 'missing parameter%' AND instr(lower(delivery_error), 'topic') > 0 THEN 'missing_topic'
  WHEN lower(delivery_error) LIKE 'missing parameter%' THEN 'missing_fields'
  WHEN lower(delivery_error) LIKE 'relay %' OR lower(delivery_error) LIKE 'form lookup returned%'
    OR lower(delivery_error) LIKE 'delivery relay%' OR lower(delivery_error) LIKE 'http 5%' THEN 'relay'
  WHEN lower(trim(delivery_error)) IN ('error', 'unknown', 'failed', 'failure') THEN 'bare'
  ELSE 'other' END`;

export const REASONS: Record<string, string> = {
  form_fill: "Couldn't fill in the office's form",
  missing_topic: "No topic was sent for an office that needs one",
  missing_fields: "The office's form needs a field we didn't send",
  relay: "Couldn't reach the sending service",
  captcha_retry: "Retried later, and the office asked for a CAPTCHA with nobody there to solve it",
  captcha_required: NOT_SENT.captcha_required.note,
  bot_wall: "The office's website blocks automated visits",
  cwc_refused: "Congress's message system refused it, with no reason",
  over_limit: "A field was too long for the office's form",
  no_form_definition: "Our sender has no form for this office",
  submitted_unconfirmed: "The office's website didn't confirm receipt",
  captcha_failed: "The CAPTCHA answer was rejected",
  no_form: "Office has no contact form we can use",
  bare: "The office's form gave no reason",
  none: "No reason recorded",
  other: "Other errors (their text isn't shown, as it can repeat what someone typed)",
};

/**
 * A detail we build ourselves from an error, never the error's own wording: field
 * names from "Missing parameters ($PHONE, $TOPIC)", or the relay's status code.
 * Anything else (a name, a line of the letter) could be in the text, so nothing is shown.
 */
export function safeDetail(category: string, raw: string | null): string | null {
  if (!raw) return null;
  if (category === "missing_fields") {
    // Only the parenthesized list right after "Missing parameters", and only $FIELD-shaped names in it.
    const list = raw.match(/^\s*missing parameters?\s*\(([^)]{0,300})\)/i)?.[1] ?? "";
    const fields = list
      .split(/[,\s]+/)
      .filter((f) => /^\$[A-Z][A-Z0-9_]{0,30}$/.test(f))
      .map((f) => f.slice(1));
    return fields.length ? `Missing: ${[...new Set(fields)].slice(0, 8).join(", ")}` : null;
  }
  if (category === "relay") {
    const relay = raw.match(/^Relay returned (5\d\d) \(([^()]{1,50})\)$/);
    if (relay && phantomReason(relay[2]) === relay[2]) return `Status ${relay[1]} (${relay[2]})`;
    const code = raw.match(/\b([45]\d\d)\b/);
    if (code) return `Status ${code[1]}`;
    if (/unreachable/i.test(raw)) return "Unreachable";
    if (/not configured/i.test(raw)) return "Not configured";
  }
  return null;
}

export interface Totals {
  messages: number;
  sends: number;
  /** Distinct hashed network addresses: close to a count of people. */
  people: number;
  /** Rows with no network hash (sends from the old site), so `people` misses them. */
  noHash: number;
  delivered: number;
  failed: number;
  /** Failures to offices that have no contact form we can use: expected, not a bug. */
  failedNoForm: number;
  /** Local retries and Action Network handoffs are separate. Only local retries can get stuck. */
  queued: number;
  queuedAn: number;
  stuck: number;
  /** CAPTCHAs under a day old: the person may still finish. */
  captcha: number;
  /** New-site CAPTCHAs nobody finished within a day. Old-site ones count as unknown: it never recorded a solve. */
  unsolved: number;
  /** Old-site statuses like "submitted" or "unknown". */
  unknown: number;
}

export interface SlotRow extends Record<string, unknown> {
  /** UTC quarter hour, "2026-12-11T17:45". */
  slot: string;
  delivered: number;
  failed: number;
  waiting: number;
  /** Old-site statuses with no known outcome. */
  unknown: number;
}

export interface OfficeRow {
  bioguideId: string;
  name: string;
  delivered: number;
  failed: number;
  waiting: number;
  unsolved: number;
  /** Most common failure reason, as a readable label. */
  topReason: string;
  /** Set when the office is on our no-contact-form list: "No contact form", "Can't send from here"… */
  noForm: string | null;
  issue: number | null;
}

export interface ReasonRow {
  key: string;
  label: string;
  count: number;
  /** Scrubbed examples of the error text, for the categories safeDetail() allows. */
  examples: string[];
  offices: string[];
  officeCount: number;
}

export interface SourceRow {
  source: string;
  sends: number;
  messages: number;
  delivered: number;
  failed: number;
  waiting: number;
}

export interface FailedRow {
  id: string;
  at: string;
  bioguideId: string;
  name: string;
  reason: string;
  detail: string | null;
  topic: string | null;
  source: string;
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
  previous: { delivered: number; failed: number; messages: number };
  slots: SlotRow[];
  offices: OfficeRow[];
  /** How many offices had a failure or an unsolved CAPTCHA (offices[] is capped). */
  officeTotal: number;
  reasons: ReasonRow[];
  sources: SourceRow[];
  recent: FailedRow[];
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
  return value && Object.hasOwn(SEND_RANGES, value) ? (value as SendRange) : "7d";
}

const num = (v: unknown) => Number(v ?? 0);

export async function sendHealth(
  db: D1Database,
  opts: { range: SendRange; includeTests?: boolean; now?: number; issues?: Map<string, number> },
): Promise<SendHealth> {
  const now = opts.now ?? Date.now();
  const hours = SEND_RANGES[opts.range].hours;
  const until = new Date(now).toISOString();
  const since = new Date(now - hours * 3600_000).toISOString();
  const prevSince = new Date(now - 2 * hours * 3600_000).toISOString();
  const captchaSince = new Date(now - CAPTCHA_GIVE_UP_HOURS * 3600_000).toISOString();
  const stuckBefore = new Date(now - STUCK_AFTER_MINUTES * 60_000).toISOString();
  const tests = (m = "") => (opts.includeTests ? "" : ` AND ${m}subject NOT LIKE '${TEST_SUBJECT}'`);
  const where = (m = "") => `${m}submitted_at >= ?1 AND ${m}submitted_at <= ?2${tests(m)}`;
  // ?1 since, ?2 until, ?3 the CAPTCHA cutoff, ?4 the stuck-queue cutoff: each query binds the ones it uses.
  const params = [since, until, captchaSince, stuckBefore];
  const q = (sql: string) => {
    const used = Math.max(0, ...[...sql.matchAll(/\?(\d)/g)].map((m) => Number(m[1])));
    return db.prepare(sql).bind(...params.slice(0, used));
  };
  const outcomes = `SELECT *, ${OUTCOME} AS outcome FROM message_submissions WHERE ${where()}`;
  const failures = `SELECT bioguide_id, recipient_name, delivery_error, ${CATEGORY} AS category FROM message_submissions WHERE ${where()} AND ${FAILED}`;

  const [totals, previous, slots, offices, officeCount, reasons, examples, sources, recent] = await db.batch([
    q(`SELECT count(*) AS messages, count(DISTINCT batch_id) AS sends, count(DISTINCT request_ip_hash) AS people,
         sum(request_ip_hash IS NULL) AS noHash, sum(outcome = 'delivered') AS delivered, sum(outcome = 'failed') AS failed,
         sum(outcome = 'failed' AND delivery_error = 'no_contact_form') AS failedNoForm,
         sum(lower(delivery_status) = 'queued_an') AS queuedAn,
         sum(lower(delivery_status) = 'queued') AS queued, sum(lower(delivery_status) = 'queued' AND submitted_at < ?4) AS stuck,
         sum(outcome = 'waiting' AND lower(delivery_status) = 'captcha_needed') AS captcha,
         sum(outcome = 'unsolved') AS unsolved, sum(outcome = 'unknown') AS unknown
       FROM (${outcomes})`),
    // Messages sent in the period before, by how they turned out (unfinished CAPTCHAs as not delivered, like the headline).
    db
      .prepare(
        `SELECT count(*) AS messages, sum(outcome = 'delivered') AS delivered, sum(outcome IN ('failed', 'unsolved')) AS failed
         FROM (SELECT ${OUTCOME} AS outcome FROM message_submissions WHERE submitted_at >= ?1 AND submitted_at < ?2${tests()})`,
      )
      .bind(prevSince, since, captchaSince),
    // Quarter hours, so zones with a :30 or :45 offset still get their own day boundaries.
    // Unfinished CAPTCHAs draw as failed: those messages didn't get through.
    q(`SELECT substr(submitted_at, 1, 14) || printf('%02d', (CAST(substr(submitted_at, 15, 2) AS INTEGER) / 15) * 15) AS slot,
         sum(outcome = 'delivered') AS delivered, sum(outcome IN ('failed', 'unsolved')) AS failed, sum(outcome = 'waiting') AS waiting,
         sum(outcome = 'unknown') AS unknown
       FROM (${outcomes}) GROUP BY 1 ORDER BY 1`),
    // Offices with a failure or a CAPTCHA nobody solved: most problems first.
    q(`SELECT bioguide_id AS bioguideId, max(recipient_name) AS name, sum(outcome = 'delivered') AS delivered, sum(outcome = 'failed') AS failed,
         sum(outcome = 'waiting') AS waiting, sum(outcome = 'unsolved') AS unsolved
       FROM (${outcomes}) GROUP BY bioguide_id HAVING failed > 0 OR unsolved > 0
       ORDER BY failed + unsolved DESC, (failed + unsolved) * 1.0 / (delivered + failed + unsolved) DESC, name LIMIT ${OFFICE_LIMIT}`),
    q(`SELECT count(*) AS n FROM (SELECT bioguide_id FROM (${outcomes}) GROUP BY bioguide_id HAVING sum(outcome IN ('failed', 'unsolved')) > 0)`),
    // Failures by category and office: at most offices × categories rows.
    q(`SELECT category, bioguide_id AS bioguideId, max(recipient_name) AS name, count(*) AS n FROM (${failures}) GROUP BY 1, 2`),
    q(`SELECT category, delivery_error AS raw, count(*) AS n FROM (${failures})
       WHERE category IN ('other', 'missing_fields', 'relay') GROUP BY 1, 2 ORDER BY n DESC LIMIT 40`),
    q(`SELECT ${SOURCE_SQL} AS source, count(DISTINCT batch_id) AS sends, count(*) AS messages, sum(outcome = 'delivered') AS delivered,
         sum(outcome IN ('failed', 'unsolved')) AS failed, sum(outcome = 'waiting') AS waiting
       FROM (${outcomes}) GROUP BY 1 ORDER BY messages DESC`),
    q(`SELECT m.id, m.submitted_at AS at, m.bioguide_id AS bioguideId, coalesce(m.recipient_name, m.bioguide_id) AS name,
         m.delivery_error AS raw, ${CATEGORY.replace(/delivery_error/g, "m.delivery_error")} AS category, m.topic, m.endpoint,
         (SELECT count(*) FROM message_submissions b WHERE b.batch_id = m.batch_id AND b.id != m.id) AS others,
         (SELECT count(*) FROM message_submissions b WHERE b.batch_id = m.batch_id AND b.id != m.id AND lower(b.delivery_status) = 'success') AS othersDelivered
       FROM message_submissions m WHERE ${where("m.")} AND ${FAILED.replace("delivery_status", "m.delivery_status")}
       ORDER BY m.submitted_at DESC LIMIT ${RECENT_LIMIT}`),
  ]);

  const t = (totals.results[0] ?? {}) as Record<string, number | null>;
  const p = (previous.results[0] ?? {}) as Record<string, number | null>;

  // Per category: its total and offices. Per office: its most common category.
  const byCategory = new Map<string, { count: number; offices: Map<string, string> }>();
  const officeTop = new Map<string, { category: string; n: number }>();
  for (const r of reasons.results as Array<{ category: string; bioguideId: string; name: string | null; n: number }>) {
    const c = byCategory.get(r.category) ?? { count: 0, offices: new Map<string, string>() };
    c.count += num(r.n);
    c.offices.set(r.bioguideId, r.name ?? r.bioguideId);
    byCategory.set(r.category, c);
    const top = officeTop.get(r.bioguideId);
    if (!top || num(r.n) > top.n) officeTop.set(r.bioguideId, { category: r.category, n: num(r.n) });
  }
  const exampleText = new Map<string, string[]>();
  for (const r of examples.results as Array<{ category: string; raw: string | null }>) {
    const text = safeDetail(r.category, r.raw);
    if (!text) continue;
    const list = exampleText.get(r.category) ?? [];
    if (list.length < 4 && !list.includes(text)) list.push(text);
    exampleText.set(r.category, list);
  }
  const reasonRows: ReasonRow[] = [...byCategory.entries()]
    .map(([key, c]) => {
      const names = [...c.offices.values()].sort();
      return {
        key,
        label: REASONS[key] ?? key,
        count: c.count,
        examples: exampleText.get(key) ?? [],
        offices: names.slice(0, 12),
        officeCount: c.offices.size,
      };
    })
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
      queuedAn: num(t.queuedAn),
      stuck: num(t.stuck),
      captcha: num(t.captcha),
      unsolved: num(t.unsolved),
      unknown: num(t.unknown),
    },
    previous: { delivered: num(p.delivered), failed: num(p.failed), messages: num(p.messages) },
    slots: (slots.results as SlotRow[]).map((h) => ({
      slot: h.slot,
      delivered: num(h.delivered),
      failed: num(h.failed),
      waiting: num(h.waiting),
      unknown: num(h.unknown),
    })),
    offices: (offices.results as Array<Record<string, unknown>>).map((o) => {
      const id = String(o.bioguideId);
      const nf = noFormOffice(id);
      const top = officeTop.get(id);
      return {
        bioguideId: id,
        name: (o.name as string | null) ?? id,
        delivered: num(o.delivered),
        failed: num(o.failed),
        waiting: num(o.waiting),
        unsolved: num(o.unsolved),
        topReason: top ? (REASONS[top.category] ?? top.category) : "CAPTCHA not finished",
        noForm: nf ? noFormLabel(nf.reason) : null,
        issue: opts.issues?.get(id) ?? null,
      };
    }),
    officeTotal: num((officeCount.results[0] as { n?: number } | undefined)?.n),
    reasons: reasonRows,
    sources: (sources.results as Array<Record<string, unknown>>).map((s) => ({
      source: String(s.source),
      sends: num(s.sends),
      messages: num(s.messages),
      delivered: num(s.delivered),
      failed: num(s.failed),
      waiting: num(s.waiting),
    })),
    recent: (recent.results as Array<Record<string, unknown>>).map((r) => {
      const category = String(r.category);
      return {
        id: String(r.id),
        at: String(r.at),
        bioguideId: String(r.bioguideId),
        name: String(r.name),
        reason: REASONS[category] ?? category,
        detail: safeDetail(category, (r.raw as string | null) ?? null),
        topic: (r.topic as string | null) || null,
        source: sourceLabel(r.endpoint as string | null),
        others: num(r.others),
        othersDelivered: num(r.othersDelivered),
      };
    }),
  };
}
