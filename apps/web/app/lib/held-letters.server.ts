// Letters kept after a form rejection or a delivery outage.
// How a held letter goes out again:
// - The hourly cron picks one letter per office as a probe when one is due (6h, 12h,
//   then daily; a failed probe pushes back the whole office), or sooner when someone
//   else's message to that office has been delivered since we last tried.
// - The probe goes through the delivery queue. The consumer takes the try's claim
//   atomically before calling Phantom, so a repeated or superseded queue message never
//   sends twice. If the probe is delivered, the office's other letters are queued.
// - We only email "delivered" when Phantom says success. Fixes merged into
//   contact-congress may not reach Action Network's Phantom, so nothing here assumes a
//   merged fix works; it just keeps trying.
// - Nothing is sent after HOLD_DAYS. Then, or if the office loses its form or its form
//   now has a CAPTCHA, we stop and email the sender how to reach the office.
// - Failed emails retry hourly. A handoff keeps its copy for delivery checks
//   (batch-letters.server.ts). Other outcomes delete the copy once emailed.
import { RECAPTCHA_OFFICES, ownSenderOffice, phantomHandsOff, noFormOffice, type POTCMessage } from "@dio/core";
import { HOLD_DAYS } from "./constants";
import { BATCH_STATES, checkBatchLetters, expireBatchCopies, TEST_SUBJECT } from "./batch-letters.server";
import { openValue, randomToken, sealValue, sha256Hex } from "./crypto.server";
import { ACTION_NETWORK_NOTE, relayOutage, unconfirmedNote } from "./message-copy";
import { simpleHtml } from "./email-html";
import { newLetterTag, validLetterTag, AN_ASSUMED_PREFIX, FORM_FILL_ERROR, fillOutForm, pinSender, RelayUnavailableError, type DeliveryResult, type RelayConfig } from "./potc.server";
import { missingTopic } from "./send.server";

export { HOLD_DAYS };
const PURPOSE = "held-letter";
/** Hours to the next try after the nth failed try (then daily). */
const RETRY_HOURS = [6, 12];
const DAILY_HOURS = 24;
/** A resend still queued this long after it was due was lost: put it back. */
const QUEUED_STALE_MINUTES = 180;
/** A resend whose send started this long ago never finished (the Worker died): put it back. */
const SENDING_STALE_MINUTES = 120;
/** Probes queued per cron run, and letters queued at once when an office's form works again. */
const PROBES_PER_RUN = 25;
const RELEASE_PER_PROBE = 500;
/** An outcome email being sent now isn't picked up by the hourly retry before this. */
const NOTIFY_LEASE_MINUTES = 10;
/** Outcome emails that keep failing are dropped (with the row) this long after the outcome. */
const NOTIFY_GRACE_DAYS = 3;

const FORM_ERROR_TEXT = "An error has occurred while filling out the remote form.";

/** Whether a failed delivery should be kept and sent again later. */
export function holdable(bioguideId: string, error: string | undefined | null, subject?: string | null, ownOffices?: ReadonlySet<string>, outage = false): boolean {
  if (noFormOffice(bioguideId)) return false;
  if (subject && TEST_SUBJECT.test(subject)) return false;
  return outage || (!phantomHandsOff(bioguideId, ownOffices) && FORM_FILL_ERROR.test(error ?? ""));
}

export interface HeldPayload {
  potc: POTCMessage;
  /** A successful send clears delivery_error before we can retry a failed email. */
  outage?: boolean;
}

export interface QueuedResend {
  kind: "resend";
  submissionId: string;
  claim: string;
  /** The office's first letter in this round: if it's delivered, the rest are queued. */
  probe?: boolean;
}

type GaveUpReason = "expired" | "no_form" | "captcha";
type Notice = "delivered" | "submitted_unconfirmed" | "queued_an" | "offer" | "missing" | GaveUpReason;

function iso(ms: number) {
  return new Date(ms).toISOString();
}

export function nextTryAfter(attempts: number, now: number): string {
  const hours = attempts === 0 ? RETRY_HOURS[0] : (RETRY_HOURS[attempts] ?? DAILY_HOURS);
  return iso(now + hours * 3600_000);
}

/**
 * The statement that holds a letter, run in the same batch as (and after) the write to
 * its message_submissions row. It holds nothing if that row doesn't exist.
 */
export async function holdStatement(db: D1Database, secret: string, submissionId: string, potc: POTCMessage, now = Date.now(), via?: "sender", queuedError?: string | null) {
  const payload = await sealValue(secret, PURPOSE, { potc, outage: relayOutage(queuedError) || undefined } satisfies HeldPayload, submissionId);
  return db
    .prepare(
      `INSERT INTO held_letters (submission_id, bioguide_id, payload, state, attempts, next_try_at, created_at, expires_at, via)
       SELECT ?1, ?2, ?3, 'waiting', 0,
              -- Not before the office's own next try: a new letter mustn't cut its backoff short.
              max(?4, coalesce((SELECT max(next_try_at) FROM held_letters WHERE bioguide_id = ?2 AND state = 'waiting'), ?4)), ?5, ?6, ?7
       -- Only the job that changed the queued row can create a hold.
       WHERE (?8 = 0 OR changes() = 1)
         AND EXISTS (SELECT 1 FROM message_submissions WHERE id = ?1 AND delivery_status = 'error'
                     AND coalesce(delivery_error, '') != 'submitted_unconfirmed' AND coalesce(delivery_error, '') NOT LIKE '${CANCELLED_PREFIX}%')
       ON CONFLICT (submission_id) DO NOTHING`,
    )
    .bind(submissionId, potc.bio_id, payload, nextTryAfter(0, now), iso(now), iso(now + HOLD_DAYS * 86400_000), via ?? null, queuedError === undefined ? 0 : 1);
}

export interface Office {
  name: string;
  phone: string | null;
  /** The office's own contact form, when we know it. */
  contactUrl: string | null;
  /** Its website, when we don't know the form. */
  website: string | null;
}

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface HeldDeps {
  db: D1Database;
  relay: RelayConfig;
  secret: string;
  site?: string;
  senateOffices?: () => Promise<string[]>;
  batchAlerts?: (unavailable: boolean, now: number) => Promise<void>;
  queue?: { send(body: QueuedResend, opts?: { delaySeconds?: number }): Promise<void> };
  send?: (m: OutgoingEmail) => Promise<unknown>;
  office?: (bioguideId: string) => Promise<Office | null>;
  /**
   * The topic to send with a held letter: the one it has if the office's form still offers it,
   * otherwise a fresh pick from the message (a form fix often replaces the topic list).
   * Undefined keeps what the letter has.
   */
  topicFor?: (bioguideId: string, current: string | undefined, text: string, relay?: RelayConfig, fetchImpl?: typeof fetch) => Promise<string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const FOOTNOTE = "If you didn't write to Congress on Democracy.io, someone may have typed your email by mistake. You can ignore this email.";

function day(isoTime: string) {
  return new Date(isoTime).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "America/Los_Angeles" });
}

function mail(to: string, subject: string, paragraphs: string[], button?: { label: string; url: string }): OutgoingEmail {
  const text = [...paragraphs, ...(button ? [`${button.label}: ${button.url}`] : []), FOOTNOTE];
  return { to, subject, text: `${text.join("\n\n")}\n\n— Democracy.io`, html: simpleHtml([...paragraphs, FOOTNOTE], button) };
}

/** Never words the sender typed (anyone can type anyone's email), only who it went to and when. */
export function deliveredEmail(to: string, recipient: string, sentAt: string, outage = false): OutgoingEmail {
  return mail(to, `Your message to ${recipient} was delivered`, [
    `Good news: your message to ${recipient} has been delivered.`,
    outage ? `Our delivery service was down when you wrote on ${day(sentAt)}. We saved your message and sent it later.`
      : `You wrote it on Democracy.io on ${day(sentAt)}, when we couldn't get it through the office's contact form. That works again, so we sent your message for you. You don't need to do anything else.`,
    "Thank you for speaking up.",
  ]);
}

export function queuedAnEmail(to: string, recipient: string, sentAt: string, outage = false): OutgoingEmail {
  return mail(to, `Your message to ${recipient} is on its way`, [
    outage ? `Our delivery service was down when you wrote on ${day(sentAt)}. We saved your message and tried again.`
      : `The message you wrote on Democracy.io on ${day(sentAt)} to ${recipient} couldn't go through the office's contact form right away.`,
    ACTION_NETWORK_NOTE,
    "Thank you for speaking up.",
  ]);
}

function reachOffice(office: Office | null) {
  const ways = [
    office?.phone ? `call ${office.phone}` : "",
    office?.contactUrl
      ? `use the office's contact form yourself at ${office.contactUrl}`
      : office?.website
        ? `find other ways to write on the office's website, ${office.website}`
        : "",
  ].filter(Boolean);
  return ways.length ? `You can still reach the office: ${ways.join(", or ")}.` : "You can still reach the office by phone through the Capitol switchboard: (202) 224-3121.";
}

export function gaveUpEmail(
  to: string,
  recipient: string,
  sentAt: string,
  office: Office | null,
  why: GaveUpReason,
  outage = false,
): OutgoingEmail {
  const reasons: Record<typeof why, string> = {
    expired: outage ? `We stopped trying after ${HOLD_DAYS} days.` : `Democracy.io still couldn't get it through the office's contact form after ${HOLD_DAYS} days of trying, so we've stopped.`,
    no_form: "The office no longer has a contact form we can send to.",
    captcha: "The office's contact form now asks people to prove they're a person, which we can't do for you.",
  };
  return mail(
    to,
    `We couldn't deliver your message to ${recipient}`,
    [
      outage ? `Our delivery service was down when you wrote to ${recipient} on ${day(sentAt)}. ${reasons[why]}`
        : `We're sorry: we couldn't deliver the message you wrote on Democracy.io on ${day(sentAt)} to ${recipient}. ${reasons[why]}`,
      reachOffice(office),
      "We've deleted the contact details we kept to send it.",
    ],
  );
}

interface HeldRow {
  state: string;
  resent: number;
  via: "sender" | null;
  submission_id: string;
  bioguide_id: string;
  payload: string;
  attempts: number;
  expires_at: string;
  notify: Notice | null;
  outcome_at: string | null;
  created_at: string;
  recipient_name: string | null;
  submitted_at: string | null;
  delivery_status: string | null;
  delivery_error: string | null;
}

// LEFT JOIN: a held row whose message record is gone must still be swept.
const ROW_SQL = `SELECT h.state, h.resent, h.submission_id, h.bioguide_id, h.via, h.payload, h.attempts, h.expires_at, h.notify, h.outcome_at, h.created_at,
    m.recipient_name, m.submitted_at, m.delivery_status, m.delivery_error
  FROM held_letters h LEFT JOIN message_submissions m ON m.id = h.submission_id`;

async function open(deps: HeldDeps, row: HeldRow) {
  return openValue<HeldPayload>(deps.secret, PURPOSE, row.payload, row.submission_id);
}

const nowOf = (deps: HeldDeps) => deps.now?.() ?? Date.now();
/** When the hourly retry may pick up an outcome email that's being sent right now. */
const lease = (deps: HeldDeps) => iso(nowOf(deps) + NOTIFY_LEASE_MINUTES * 60_000);

/**
 * A handoff or offer still needs its copy after the email. Other notices finish the hold.
 * A failed email leaves the row to be tried again in an hour.
 */
async function notify(deps: HeldDeps, row: HeldRow, token?: string) {
  const payload = await open(deps, row);
  const to = payload?.potc.fields.$EMAIL;
  const outage = payload?.outage || relayOutage(row.delivery_error);
  const recipient = row.recipient_name ?? row.bioguide_id;
  const sentAt = row.submitted_at ?? row.created_at;
  if (deps.send && to && row.notify) {
    try {
      if (row.notify === "delivered") await deps.send(deliveredEmail(to, recipient, sentAt, outage));
      else if (row.notify === "queued_an") await deps.send(queuedAnEmail(to, recipient, sentAt, outage));
      else {
        // No link to the letter: the address was typed, not proven, and they may not have asked for a copy.
        const office = (await deps.office?.(row.bioguide_id).catch(() => null)) ?? null;
        if (row.notify === "offer" || row.notify === "missing") {
          const offer = row.notify === "offer";
          const date = new Date(row.expires_at).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short", timeZone: "America/Los_Angeles" });
          await deps.send(mail(to, `We couldn't confirm delivery to ${recipient}`, [
            `We can't confirm that your message to ${recipient} arrived. It probably didn't.`,
            offer ? `You can send it again with the button below until ${date} Pacific time. If the first one arrives late, the office may get two copies.`
              : "We already tried sending it again. We won't send another copy.",
            reachOffice(office),
          ], offer ? { label: "Send it again", url: `${deps.site}/resend?t=${token}` } : undefined));
        } else if (row.notify === "submitted_unconfirmed") {
          await deps.send(mail(to, `An update on your message to ${recipient}`, [
            outage ? `Our delivery service was down when you wrote to ${recipient} on ${day(sentAt)}. We saved your message and tried again.`
              : `When you wrote to ${recipient} on Democracy.io on ${day(sentAt)}, the office's form wasn't working. We saved your message and tried again.`,
            unconfirmedNote(office?.phone),
            "We've deleted the contact details we kept to send it.",
          ]));
        } else {
          await deps.send(gaveUpEmail(to, recipient, sentAt, office, row.notify, outage));
        }
      }
    } catch (err) {
      // Never log the address. Past the grace period, drop it with its details.
      console.error("held letter email failed", (err as Error).name);
      if (row.state !== "notifying" || nowOf(deps) < Date.parse(row.outcome_at ?? iso(nowOf(deps))) + NOTIFY_GRACE_DAYS * 86400_000) {
        await deps.db
          .prepare("UPDATE held_letters SET next_try_at = ? WHERE submission_id = ? AND state = ? AND notify = ?")
          .bind(iso(nowOf(deps) + 3600_000), row.submission_id, row.state, row.notify)
          .run();
        return;
      }
    }
  }
  if (row.state === "watching" || row.state === "offered") {
    await deps.db.prepare("UPDATE held_letters SET notify = NULL WHERE submission_id = ? AND state = ? AND notify = ?")
      .bind(row.submission_id, row.state, row.notify).run();
  } else {
    await deps.db.prepare("DELETE FROM held_letters WHERE submission_id = ? AND state = ?").bind(row.submission_id, row.state).run();
  }
}

/**
 * Records an outcome and emails it. `claim` is the try that's finishing; without one, only
 * a waiting letter can be finished. Returns false if someone else already moved it on.
 */
async function finish(deps: HeldDeps, row: HeldRow, why: GaveUpReason, claim?: string): Promise<boolean> {
  const owned = claim ? "state = 'sending' AND claim = ?" : "state = 'waiting'";
  const r = await deps.db
    .prepare(`UPDATE held_letters SET state = 'notifying', notify = ?, outcome_at = ?, claim = NULL, next_try_at = ? WHERE submission_id = ? AND ${owned}`)
    .bind(why, iso(nowOf(deps)), lease(deps), row.submission_id, ...(claim ? [claim] : []))
    .run();
  if (r.meta.changes !== 1) return false;
  // Say why it ended, so triage doesn't keep counting it as a broken form.
  const reason = why === "no_form" ? "no_contact_form" : why === "captcha" ? "captcha_after_retry" : null;
  if (reason) {
    await deps.db.prepare("UPDATE message_submissions SET delivery_error = ? WHERE id = ? AND delivery_status = 'error'").bind(reason, row.submission_id).run();
  }
  await notify(deps, { ...row, state: "notifying", notify: why, outcome_at: iso(nowOf(deps)) });
  return true;
}

/** Marks one waiting, unexpired letter as queued and queues it. Returns whether it was queued. */
async function claimAndQueue(deps: HeldDeps, submissionId: string, { delaySeconds = 0, probe = false } = {}): Promise<boolean> {
  if (!deps.queue) return false;
  const now = nowOf(deps);
  const claim = randomToken(12);
  // A probe is queued only if none of its office's letters is already out, in the same statement.
  const r = await deps.db
    .prepare(
      `UPDATE held_letters SET state = 'queued', claim = ?, queued_at = ? WHERE submission_id = ? AND state = 'waiting' AND expires_at > ?
       ${probe ? "AND NOT EXISTS (SELECT 1 FROM held_letters o WHERE o.bioguide_id = held_letters.bioguide_id AND o.state IN ('queued', 'sending'))" : ""}`,
    )
    .bind(claim, iso(now + delaySeconds * 1000), submissionId, iso(now))
    .run();
  if (r.meta.changes !== 1) return false;
  try {
    await deps.queue.send({ kind: "resend", submissionId, claim, probe }, delaySeconds ? { delaySeconds } : undefined);
    return true;
  } catch (err) {
    // Not queued: let a later run pick it up.
    await deps.db.prepare("UPDATE held_letters SET state = 'waiting', claim = NULL, queued_at = NULL WHERE submission_id = ? AND claim = ? AND state = 'queued'").bind(submissionId, claim).run();
    throw err;
  }
}

/**
 * Only a form-fill error is evidence of a handoff. Revoke the claim in the same
 * batch so a late response cannot replace it.
 */
async function retireRecaptchaHolds(db: D1Database, ts: string, ownOffices?: ReadonlySet<string>) {
  const ids = JSON.stringify(RECAPTCHA_OFFICES.filter((id) => !noFormOffice(id) && phantomHandsOff(id, ownOffices)));
  const held = "via IS NULL AND bioguide_id IN (SELECT value FROM json_each(?)) AND state IN ('waiting', 'queued', 'sending') AND notify IS NULL";
  const status = db.prepare(`UPDATE message_submissions SET delivery_status = 'queued_an', delivery_error = ?
                WHERE delivery_status = 'error' AND instr(lower(delivery_error), ?) > 0
                  AND id IN (SELECT submission_id FROM held_letters WHERE ${held})`).bind(AN_ASSUMED_PREFIX + FORM_ERROR_TEXT, FORM_FILL_ERROR.source, ids);
  const handed = `${held} AND EXISTS (SELECT 1 FROM message_submissions WHERE id = held_letters.submission_id AND delivery_status = 'queued_an')`;
  try {
    await db.batch([
      status,
      db.prepare(`UPDATE held_letters SET state = 'watching', notify = CASE WHEN resent = 0 THEN 'queued_an' END, outcome_at = coalesce(last_tried_at, created_at),
                  -- From now, not the last try: an old hold must live long enough to email its sender.
                  expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', ?, '+3 days'),
                  last_tried_at = NULL, claim = NULL, next_try_at = ?
                WHERE ${handed}`).bind(ts, ts, ids),
      db.prepare(`DELETE FROM held_letters WHERE state = 'watching' AND notify = 'queued_an'
                  AND EXISTS (SELECT 1 FROM message_submissions WHERE id = held_letters.submission_id AND ltrim(subject) LIKE 'TEST - please ignore%')`),
    ]);
  } catch {
    await db.batch([status, db.prepare(`DELETE FROM held_letters WHERE ${handed}`).bind(ids)]);
  }
}

/**
 * The hourly job: recovers lost resends, gives up on letters held too long or whose office
 * lost its form, retries outcome emails, and queues one probe per office that's due.
 */
export async function runHeldLetters(deps: HeldDeps): Promise<{ probed: string[]; gaveUp: number }> {
  const now = nowOf(deps);
  const ts = iso(now);
  await retireRecaptchaHolds(deps.db, ts, deps.relay.ownOffices);
  await deps.db.batch([
    // An older Worker may still have a handoff notice awaiting retry.
    deps.db.prepare(`UPDATE held_letters SET state = 'watching', last_tried_at = NULL,
      expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', outcome_at, '+3 days')
      WHERE state = 'notifying' AND notify = 'queued_an' AND outcome_at IS NOT NULL`),
    expireBatchCopies(deps.db, ts),
    deps.db.prepare("UPDATE held_letters SET state = 'waiting', claim = NULL WHERE state = 'queued' AND queued_at < ?").bind(iso(now - QUEUED_STALE_MINUTES * 60_000)),
    deps.db.prepare("UPDATE held_letters SET state = 'waiting', claim = NULL WHERE state = 'sending' AND started_at < ?").bind(iso(now - SENDING_STALE_MINUTES * 60_000)),
    // A backstop: nothing outlives its expiry by more than a week, whatever its state.
    deps.db.prepare("DELETE FROM held_letters WHERE expires_at < ?").bind(iso(now - 7 * 86400_000)),
  ]);

  try {
    await checkBatchLetters(deps, now);
  } catch (err) {
    console.error("Batch check failed", (err as Error).name);
  }

  let gaveUp = 0;
  // Expired letters, a page at a time so a backlog can't wait past its expiry.
  for (let page = 0; page < 10; page++) {
    const expired = (await deps.db.prepare(`${ROW_SQL} WHERE h.state = 'waiting' AND h.expires_at <= ? LIMIT 100`).bind(ts).all<HeldRow>()).results;
    for (const row of expired) if (await finish(deps, row, "expired")) gaveUp++;
    if (expired.length < 100) break;
  }
  const offices = (
    await deps.db
      .prepare(
        `SELECT bioguide_id, min(CASE WHEN state = 'waiting' THEN next_try_at END) AS due,
                max(coalesce(last_tried_at, created_at)) AS checked, sum(state IN ('queued', 'sending')) AS busy
         FROM held_letters WHERE state IN ('waiting', 'queued', 'sending')
         GROUP BY bioguide_id ORDER BY due`,
      )
      .all<{ bioguide_id: string; due: string | null; checked: string; busy: number }>()
  ).results;
  // Offices that lost their contact form while letters waited.
  for (const o of offices.filter((x) => noFormOffice(x.bioguide_id))) {
    const rows = (await deps.db.prepare(`${ROW_SQL} WHERE h.bioguide_id = ? AND h.state = 'waiting' LIMIT 200`).bind(o.bioguide_id).all<HeldRow>()).results;
    for (const row of rows) if (await finish(deps, row, "no_form")) gaveUp++;
  }
  // Newly retired Action Network holds and outcome emails that failed before.
  const unsent = (await deps.db.prepare(`${ROW_SQL} WHERE h.notify IS NOT NULL AND h.next_try_at <= ? ORDER BY h.next_try_at LIMIT 100`).bind(ts).all<HeldRow>()).results;
  for (const row of unsent) {
    // Take it first, so two runs (or a run and the consumer) can't both email.
    const token = row.notify === "offer" ? randomToken() : undefined;
    const took = await deps.db.prepare(
      `UPDATE held_letters SET next_try_at = ?, token_hash = ?
       WHERE submission_id = ? AND state = ? AND notify = ? AND next_try_at <= ?
         AND (state = 'notifying' OR expires_at > ?)`,
    ).bind(lease(deps), token ? await sha256Hex(token) : null, row.submission_id, row.state, row.notify, ts, iso(nowOf(deps))).run();
    if (took.meta.changes === 1) await notify(deps, row, token);
  }

  const probed: string[] = [];
  for (const o of offices) {
    if (probed.length >= PROBES_PER_RUN) break;
    if (o.busy > 0 || !o.due || noFormOffice(o.bioguide_id)) continue;
    if (o.due > ts) {
      // Someone's message to this office got through since we last tried: the form likely works again.
      const won = await deps.db
        .prepare("SELECT 1 AS x FROM message_submissions WHERE bioguide_id = ? AND delivery_status = 'success' AND submitted_at > ? LIMIT 1")
        .bind(o.bioguide_id, o.checked)
        .first();
      if (!won) continue;
    }
    // The letter that's been due longest, or (after someone else's success) the oldest.
    const probe = await deps.db
      .prepare(
        // Fewest tries first, so one letter that can never go (say, it lacks a field the fixed form now needs) can't keep the others waiting.
        "SELECT submission_id FROM held_letters WHERE bioguide_id = ? AND state = 'waiting' AND expires_at > ? ORDER BY next_try_at > ?, attempts, created_at LIMIT 1",
      )
      .bind(o.bioguide_id, ts, ts)
      .first<{ submission_id: string }>();
    if (probe && (await claimAndQueue(deps, probe.submission_id, { probe: true }))) probed.push(o.bioguide_id);
  }
  return { probed, gaveUp };
}

/** Admin "Try again now" queues one probe unless one is already out. */
export async function retryOfficeNow(deps: HeldDeps, bioguideId: string): Promise<"queued" | "busy" | "none"> {
  const route = phantomHandsOff(bioguideId, deps.relay.ownOffices)
    ? "AND (via = 'sender' OR EXISTS (SELECT 1 FROM message_submissions WHERE id = held_letters.submission_id AND delivery_error LIKE 'Relay %'))" : "";
  const ts = iso(nowOf(deps));
  const busy = await deps.db.prepare(`SELECT 1 AS x FROM held_letters WHERE bioguide_id = ? AND state IN ('queued', 'sending') ${route} LIMIT 1`).bind(bioguideId).first();
  if (busy) return "busy";
  const probe = await deps.db
    .prepare(`SELECT submission_id FROM held_letters WHERE bioguide_id = ? AND state = 'waiting' AND expires_at > ? ${route} ORDER BY attempts, created_at LIMIT 1`)
    .bind(bioguideId, ts)
    .first<{ submission_id: string }>();
  if (!probe) return "none";
  return (await claimAndQueue(deps, probe.submission_id, { probe: true })) ? "queued" : "busy";
}

/** Queue consumer step for one resend. */
export async function processResend(deps: HeldDeps, job: QueuedResend): Promise<void> {
  const now = nowOf(deps);
  // Take this try atomically: a repeated message, or one a later run superseded, stops here.
  const took = await deps.db
    .prepare("UPDATE held_letters SET state = 'sending', started_at = ? WHERE submission_id = ? AND state = 'queued' AND claim = ?")
    .bind(iso(now), job.submissionId, job.claim)
    .run();
  if (took.meta.changes !== 1) return;
  const row = await deps.db.prepare(`${ROW_SQL} WHERE h.submission_id = ?`).bind(job.submissionId).first<HeldRow>();
  // Deleted in between (the sender deleted their account).
  if (!row) return;
  const mine = "submission_id = ? AND state = 'sending' AND claim = ?";
  const drop = () => deps.db.prepare(`DELETE FROM held_letters WHERE ${mine}`).bind(row.submission_id, job.claim).run();
  if (row.delivery_status !== "error") {
    // Delivered some other way, or its record is gone: nothing to send.
    await drop();
    return;
  }
  if (noFormOffice(row.bioguide_id)) {
    await finish(deps, row, "no_form", job.claim);
    return;
  }
  const relay = row.via === "sender" ? pinSender(deps.relay, row.bioguide_id) : deps.relay;
  // A probe already in the queue before the list changed can arrive before cron.
  if (phantomHandsOff(row.bioguide_id, relay.ownOffices) && FORM_FILL_ERROR.test(row.delivery_error ?? "")) {
    await retireRecaptchaHolds(deps.db, iso(now), deps.relay.ownOffices);
    return;
  }
  if (iso(now) >= row.expires_at) {
    await finish(deps, row, "expired", job.claim);
    return;
  }
  const payload = await open(deps, row);
  if (!payload) {
    // Sealed with a secret we no longer have: it can never be sent, and we can't tell the sender.
    await drop();
    console.error("held letter unreadable");
    return;
  }

  // A probe retired above didn't actually try again. Keep its original handoff time.
  const via = ownSenderOffice(row.bioguide_id, relay.ownOffices) ? "sender" : null;
  const pinned = await deps.db.prepare(`UPDATE held_letters SET via = ?, last_tried_at = ? WHERE ${mine}`)
    .bind(via, iso(now), row.submission_id, job.claim).run();
  if (!pinned.meta.changes) return;
  let potc = payload.potc;
  if (!validLetterTag(potc.campaign_tag)) {
    potc = { ...potc, campaign_tag: newLetterTag() };
    const sealed = await sealValue(deps.secret, PURPOSE, { ...payload, potc }, row.submission_id);
    const [saved] = await deps.db.batch([
      deps.db.prepare(`UPDATE held_letters SET payload = ? WHERE ${mine}`).bind(sealed, row.submission_id, job.claim),
      deps.db.prepare("UPDATE message_submissions SET campaign_tag = ? WHERE id = ? AND changes() = 1").bind(potc.campaign_tag, row.submission_id),
    ]);
    if (!saved.meta.changes) return;
  }
  const text = `${potc.fields.$SUBJECT ?? ""}\n\n${potc.fields.$MESSAGE ?? ""}`;
  // A form fix often replaces the topic list: send a topic the office offers today.
  const fresh = await deps.topicFor?.(row.bioguide_id, potc.fields.$TOPIC, text, relay, deps.fetchImpl).catch(() => undefined);
  if (fresh && fresh !== potc.fields.$TOPIC) potc = { ...potc, fields: { ...potc.fields, $TOPIC: fresh } };
  const fill = async (msg: POTCMessage): Promise<DeliveryResult | "unreachable" | "expired"> => {
    // Checked right before every send: the topic lookup takes time, and nothing goes out after the deadline.
    if (iso(nowOf(deps)) >= row.expires_at) return "expired";
    try {
      return await fillOutForm(relay, msg, row.submission_id, deps.fetchImpl);
    } catch (err) {
      if (!(err instanceof RelayUnavailableError)) throw err;
      if (err.outage === "unreachable" || ownSenderOffice(row.bioguide_id, relay.ownOffices)) return "unreachable";
      return { status: "error", error: err.message };
    }
  };
  let result = await fill(potc);
  // Nothing was sent (Phantom checks required fields first): the form gained a topic field.
  if (typeof result === "object" && result.status === "error" && !potc.fields.$TOPIC && missingTopic(result.error)) {
    const topic = await deps.topicFor?.(row.bioguide_id, undefined, text, relay, deps.fetchImpl).catch(() => undefined);
    if (topic) {
      potc = { ...potc, fields: { ...potc.fields, $TOPIC: topic } };
      result = await fill(potc);
    }
  }
  if (result === "expired") {
    await finish(deps, row, "expired", job.claim);
    return;
  }
  if (result === "unreachable") {
    // Phantom never got the request. Our own sender also deduplicates by submission ID.
    await deps.db
      .prepare(`UPDATE held_letters SET state = 'waiting', claim = NULL, next_try_at = ? WHERE ${mine}`)
      .bind(iso(now + 3600_000), row.submission_id, job.claim)
      .run();
    return;
  }
  if (result.status === "success" || result.status === "queued_an" || result.error === "submitted_unconfirmed") {
    // A submit may have reached the office. Never retry the letter, even if the email fails.
    const delivered = result.status === "success";
    const notice = delivered ? "delivered" : result.status === "queued_an" ? "queued_an" : "submitted_unconfirmed";
    const error = notice === "queued_an" ? AN_ASSUMED_PREFIX + FORM_ERROR_TEXT : result.error ?? null;
    const at = nowOf(deps);
    const batch = notice === "queued_an";
    const state = batch ? "watching" : "notifying";
    const record = (dropCopy = false) => deps.db.batch([
      dropCopy
        ? deps.db.prepare(`DELETE FROM held_letters WHERE ${mine}`).bind(row.submission_id, job.claim)
        : deps.db.prepare(`UPDATE held_letters SET state = ?, notify = ?, outcome_at = ?, claim = NULL, next_try_at = ?,
            expires_at = ?, last_tried_at = NULL WHERE ${mine}`)
          .bind(state, batch && row.resent ? null : notice, iso(at), lease(deps), batch ? iso(at + 3 * 86400_000) : row.expires_at, row.submission_id, job.claim),
      deps.db.prepare(
        `UPDATE message_submissions SET delivery_status = ?, delivered_at = ?, delivery_error = ?, delivery_url = NULL, topic = coalesce(?, topic), campaign_tag = ?
         WHERE id = ? AND changes() = 1`,
      ).bind(result.status, delivered ? iso(at) : null, error, potc.fields.$TOPIC ?? null, potc.campaign_tag, row.submission_id),
    ]);
    const test = batch && TEST_SUBJECT.test(potc.fields.$SUBJECT ?? "");
    const r = await record(test).catch(() => record(batch));
    if (!r[0].meta.changes) return;
    if (!test && !(batch && row.resent)) await notify(deps, { ...row, state, notify: notice, outcome_at: iso(at) });
    // A handoff also shows the outage is over.
    if (notice !== "submitted_unconfirmed" && job.probe) await releaseOffice(deps, row.bioguide_id);
    return;
  }
  if (result.status === "captcha_needed" || result.error === "captcha_required") {
    // The fixed form has a CAPTCHA: nobody can answer it in the background.
    await finish(deps, row, "captcha", job.claim);
    return;
  }
  // A 5xx can follow a submission. Back off for the whole office, just as for a form error.
  // Probes rotate through the office's letters.
  const round = (await deps.db.prepare("SELECT max(attempts) AS n FROM held_letters WHERE bioguide_id = ? AND state IN ('waiting', 'queued', 'sending')").bind(row.bioguide_id).first<{ n: number | null }>())?.n ?? 0;
  const next = nextTryAfter(round + 1, now);
  const backoff = [
    deps.db.prepare(`UPDATE held_letters SET state = 'waiting', claim = NULL, next_try_at = ?, attempts = attempts + 1 WHERE ${mine}`).bind(next, row.submission_id, job.claim),
    deps.db.prepare("UPDATE held_letters SET next_try_at = max(next_try_at, ?) WHERE bioguide_id = ? AND state = 'waiting'").bind(next, row.bioguide_id),
  ];
  // A later reCAPTCHA listing can turn this answer into a handoff. The payload remembers the outage.
  if (relayOutage(row.delivery_error) && FORM_FILL_ERROR.test(result.error ?? "")) {
    backoff.unshift(deps.db.prepare(
      `UPDATE message_submissions SET delivery_error = ? WHERE id = ? AND delivery_status = 'error'
       AND EXISTS (SELECT 1 FROM held_letters WHERE ${mine} AND via IS NULL)`,
    ).bind(FORM_ERROR_TEXT, row.submission_id, row.submission_id, job.claim));
  }
  await deps.db.batch(backoff);
}

/** An office's form delivered its probe: queue the rest of its letters now, 15 seconds apart. */
async function releaseOffice(deps: HeldDeps, bioguideId: string) {
  // Any that can't be queued now are due at the next hourly run.
  await deps.db.prepare("UPDATE held_letters SET next_try_at = ? WHERE bioguide_id = ? AND state = 'waiting'").bind(iso(nowOf(deps)), bioguideId).run();
  const rest = (
    await deps.db
      .prepare("SELECT submission_id FROM held_letters WHERE bioguide_id = ? AND state = 'waiting' AND expires_at > ? ORDER BY created_at LIMIT ?")
      .bind(bioguideId, iso(nowOf(deps)), RELEASE_PER_PROBE)
      .all<{ submission_id: string }>()
  ).results;
  let i = 0;
  for (const r of rest) {
    // A failed enqueue leaves the letter waiting; the hourly run sees the office deliver again and picks it up.
    if (await claimAndQueue(deps, r.submission_id, { delaySeconds: i * 15 }).catch(() => false)) i++;
  }
}

/** Waiting letters by office, for /admin/sends. No personal details. */
export async function heldSummary(db: D1Database) {
  return (
    await db
      .prepare(
        `SELECT bioguide_id, count(*) AS letters, min(created_at) AS oldest, min(next_try_at) AS next_try,
                max(attempts) AS attempts, sum(state IN ('queued', 'sending')) AS sending
         FROM held_letters WHERE state IN ('waiting', 'queued', 'sending') GROUP BY bioguide_id ORDER BY letters DESC, oldest`,
      )
      .all<{ bioguide_id: string; letters: number; oldest: string; next_try: string; attempts: number; sending: number }>()
  ).results;
}

export const CANCELLED_PREFIX = "cancelled_by_sender";

/**
 * The sender asked us not to send it (from the receipt): delete the letter and its details,
 * mark it cancelled and take it off any public letter page.
 */
export async function cancelHeld(db: D1Database, submissionId: string): Promise<"cancelled" | "sending" | "delivered" | "queued_an" | "gone"> {
  // One batch (one transaction): mark it cancelled and private while its hold still waits, then drop the hold.
  // A queued resend that hasn't started yet can still be stopped: its consumer finds nothing to take.
  const cancellable = "state IN ('waiting', 'queued')";
  const [, r] = await db.batch([
    db
      .prepare(
        `UPDATE message_submissions SET delivery_error = ? || ': ' || coalesce(delivery_error, ''), is_public = 0, public_signature = NULL, moderation_status = NULL
         WHERE id = ? AND delivery_status = 'error' AND EXISTS (SELECT 1 FROM held_letters WHERE submission_id = ? AND ${cancellable})`,
      )
      .bind(CANCELLED_PREFIX, submissionId, submissionId),
    db.prepare(`DELETE FROM held_letters WHERE submission_id = ? AND ${cancellable}`).bind(submissionId),
    db.prepare(`DELETE FROM held_letters WHERE submission_id = ? AND (state IN ${BATCH_STATES} OR notify = 'queued_an')`).bind(submissionId),
  ]);
  if (r.meta.changes === 1) return "cancelled";
  const held = await db.prepare("SELECT state, notify FROM held_letters WHERE submission_id = ?").bind(submissionId).first<{ state: string; notify: Notice | null }>();
  if (held?.state === "sending") return "sending";
  if (held?.notify === "delivered") return "delivered";
  if (held?.notify === "queued_an") return "queued_an";
  const m = await db.prepare("SELECT delivery_status FROM message_submissions WHERE id = ?").bind(submissionId).first<{ delivery_status: string }>();
  if (m?.delivery_status === "queued_an") return "queued_an";
  return m?.delivery_status === "success" ? "delivered" : "gone";
}

/** A stored message's status with its hold: 'held' while we keep it, 'cancelled' if the sender stopped it. `m` is the table alias with its dot. */
export function heldStatusSql(m = ""): string {
  return `CASE
  WHEN ${m}delivery_status = 'error' AND (${m}delivery_error = 'submitted_unconfirmed'
    OR ${m}delivery_error GLOB 'Sender unreachable:*'
    OR (${m}delivery_error GLOB 'Sender returned 5[0-9][0-9]' AND ${m}delivery_error != 'Sender returned 503')) THEN 'submitted_unconfirmed'
  WHEN ${m}delivery_status = 'error' AND ${m}delivery_error IN ('captcha_required', 'bot_wall', 'cwc_refused') THEN ${m}delivery_error
  WHEN ${m}delivery_status = 'error' AND ${m}delivery_error = 'over_limit ($SUBJECT)' THEN 'subject_over_limit'
  WHEN ${m}delivery_status = 'error' AND ${m}delivery_error GLOB 'over_limit ($*)' THEN 'over_limit'
  WHEN ${m}delivery_status = 'error' AND EXISTS (SELECT 1 FROM held_letters h WHERE h.submission_id = ${m}id AND h.state IN ('waiting', 'queued', 'sending')) THEN 'held'
  WHEN ${m}delivery_status = 'error' AND ${m}delivery_error LIKE '${CANCELLED_PREFIX}%' THEN 'cancelled'
  ELSE ${m}delivery_status END`;
}
