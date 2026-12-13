// Letters an office's contact form rejected, kept so we can send them again once the
// form is fixed (Sina, 2026-12-13). The sender is told on /sent that we usually fix
// broken forms within a day or two and that we'll email them when it's delivered.
//
// How a held letter goes out again:
// - The hourly cron picks one letter per office as a probe when its next try is due
//   (6h, 12h, then daily), or sooner when someone else's message to that office has
//   been delivered since we last tried (the form works again).
// - The probe goes through the delivery queue. If it's delivered, every other letter
//   held for that office is queued at once.
// - We only email "delivered" when Phantom says success. Fixes merged into
//   contact-congress may not reach Action Network's Phantom, so nothing here assumes a
//   merged fix works; it just keeps trying.
// - After HOLD_DAYS we stop, email the sender how to reach the office, and delete
//   their details. Same if the office loses its contact form.
//
// The held row's payload holds the sender's name, address, email and phone, encrypted.
// It's deleted as soon as the letter is delivered or given up.
import { noFormOffice, type POTCMessage } from "@dio/core";
import { openValue, randomToken, sealValue } from "./crypto.server";
import { HOLD_DAYS } from "./constants";
import { simpleHtml } from "./email-html";
import { fillOutForm, RelayUnavailableError, type DeliveryResult, type RelayConfig } from "./potc.server";
import { missingTopic, type TopicPicker } from "./send.server";

export { HOLD_DAYS };
const PURPOSE = "held-letter";
/** Hours to the next try after the nth failed resend (then daily). */
const RETRY_HOURS = [6, 12];
const DAILY_HOURS = 24;
/** A resend queued this long ago with no outcome was lost: try it again. */
const STUCK_MINUTES = 30;
/** Probes queued per cron run, and letters queued at once when an office's form works again. */
const PROBES_PER_RUN = 25;
const RELEASE_PER_PROBE = 50;

/** Errors that a fixed form won't change: the office has no form, or a CAPTCHA nobody can solve in the background. */
const NOT_HOLDABLE = /^(no_contact_form|captcha_after_retry|captcha_failed)$/;

/** Whether a failed delivery should be kept and sent again later. */
export function holdable(bioguideId: string, error: string | undefined | null): boolean {
  if (noFormOffice(bioguideId)) return false;
  return !NOT_HOLDABLE.test((error ?? "").trim());
}

export interface HeldPayload {
  potc: POTCMessage;
}

export interface QueuedResend {
  kind: "resend";
  submissionId: string;
  claim: string;
}

function iso(ms: number) {
  return new Date(ms).toISOString();
}

export function nextTryAfter(attempts: number, now: number): string {
  const hours = attempts === 0 ? RETRY_HOURS[0] : (RETRY_HOURS[attempts] ?? DAILY_HOURS);
  return iso(now + hours * 3600_000);
}

/** The statement that holds a letter, run in the same batch as its message_submissions row. */
export async function holdStatement(db: D1Database, secret: string, submissionId: string, potc: POTCMessage, now = Date.now()) {
  const payload = await sealValue(secret, PURPOSE, { potc } satisfies HeldPayload, submissionId);
  return db
    .prepare(
      `INSERT INTO held_letters (submission_id, bioguide_id, payload, state, attempts, next_try_at, created_at, expires_at)
       VALUES (?, ?, ?, 'waiting', 0, ?, ?, ?) ON CONFLICT (submission_id) DO NOTHING`,
    )
    .bind(submissionId, potc.bio_id, payload, nextTryAfter(0, now), iso(now), iso(now + HOLD_DAYS * 86400_000));
}

export interface Office {
  name: string;
  phone: string | null;
  contactUrl: string | null;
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
  queue?: { send(body: QueuedResend, opts?: { delaySeconds?: number }): Promise<void> };
  send?: (m: OutgoingEmail) => Promise<unknown>;
  office?: (bioguideId: string) => Promise<Office | null>;
  topicFor?: TopicPicker;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const FOOTNOTE = "If you didn't write to Congress on Democracy.io, someone may have typed your email by mistake. You can ignore this email.";

function day(isoTime: string) {
  return new Date(isoTime).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "America/New_York" });
}

function mail(to: string, subject: string, paragraphs: string[]): OutgoingEmail {
  const all = [...paragraphs, FOOTNOTE];
  return { to, subject, text: `${all.join("\n\n")}\n\n— Democracy.io`, html: simpleHtml(all) };
}

/**
 * Never words the sender typed (anyone can type anyone's email), only who it went to and when.
 */
export function deliveredEmail(to: string, recipient: string, sentAt: string): OutgoingEmail {
  return mail(to, `Your message to ${recipient} was delivered`, [
    `Good news: your message to ${recipient} has been delivered.`,
    `You wrote it on Democracy.io on ${day(sentAt)}, when the office's contact form wasn't working. The form works again, so we sent your message for you. You don't need to do anything else.`,
    "Thank you for speaking up.",
  ]);
}

export function gaveUpEmail(to: string, recipient: string, sentAt: string, office: Office | null, why: "expired" | "no_form"): OutgoingEmail {
  const reach =
    office?.phone && office.contactUrl
      ? `You can still reach the office: call ${office.phone}, or use the office's own contact form at ${office.contactUrl}`
      : office?.phone
        ? `You can still reach the office by phone: ${office.phone}.`
        : office?.contactUrl
          ? `You can still reach the office through its own contact form: ${office.contactUrl}`
          : "You can still reach the office by phone through the Capitol switchboard: (202) 224-3121.";
  return mail(to, `We couldn't deliver your message to ${recipient}`, [
    why === "no_form"
      ? `We're sorry: we couldn't deliver the message you wrote on Democracy.io on ${day(sentAt)} to ${recipient}. The office no longer has a contact form we can send to.`
      : `We're sorry: we couldn't deliver the message you wrote on Democracy.io on ${day(sentAt)} to ${recipient}. The office's contact form was broken, and it still wasn't working after ${HOLD_DAYS} days, so we've stopped trying.`,
    reach,
    "We've deleted the contact details we kept to send it.",
  ]);
}

interface HeldRow {
  submission_id: string;
  bioguide_id: string;
  payload: string;
  attempts: number;
  expires_at: string;
  recipient_name: string | null;
  submitted_at: string;
  delivery_status: string;
}

async function emailSender(deps: HeldDeps, row: HeldRow, build: (to: string, recipient: string) => OutgoingEmail, payload: HeldPayload | null) {
  const to = payload?.potc.fields.$EMAIL;
  if (!deps.send || !to) return;
  try {
    await deps.send(build(to, row.recipient_name ?? row.bioguide_id));
  } catch (err) {
    // The letter's outcome is already recorded; a lost email mustn't send it again. Never log the address.
    console.error("held letter email failed", (err as Error).name);
  }
}

/** Stops trying: the letter stays recorded as not delivered, its sender is told, and their details are deleted. */
async function giveUp(deps: HeldDeps, row: HeldRow, payload: HeldPayload | null, why: "expired" | "no_form") {
  const stmts = [deps.db.prepare("DELETE FROM held_letters WHERE submission_id = ?").bind(row.submission_id)];
  if (why === "no_form") {
    stmts.push(deps.db.prepare("UPDATE message_submissions SET delivery_error = 'no_contact_form' WHERE id = ? AND delivery_status = 'error'").bind(row.submission_id));
  }
  const r = await deps.db.batch(stmts);
  // Someone else (a parallel run) already gave up on it.
  if (!r[0].meta.changes) return;
  const office = (await deps.office?.(row.bioguide_id).catch(() => null)) ?? null;
  await emailSender(deps, row, (to, name) => gaveUpEmail(to, name, row.submitted_at, office, why), payload);
}

const ROW_SQL = `SELECT h.submission_id, h.bioguide_id, h.payload, h.attempts, h.expires_at, m.recipient_name, m.submitted_at, m.delivery_status
  FROM held_letters h JOIN message_submissions m ON m.id = h.submission_id`;

async function open(deps: HeldDeps, row: HeldRow) {
  return openValue<HeldPayload>(deps.secret, PURPOSE, row.payload, row.submission_id);
}

/** Marks one waiting letter as being sent and queues it. Returns whether it was queued. */
async function claimAndQueue(deps: HeldDeps, submissionId: string, delaySeconds = 0): Promise<boolean> {
  if (!deps.queue) return false;
  const now = deps.now?.() ?? Date.now();
  const claim = randomToken(12);
  const r = await deps.db
    .prepare("UPDATE held_letters SET state = 'sending', claim = ?, last_tried_at = ? WHERE submission_id = ? AND state = 'waiting'")
    .bind(claim, iso(now), submissionId)
    .run();
  if (r.meta.changes !== 1) return false;
  try {
    await deps.queue.send({ kind: "resend", submissionId, claim }, delaySeconds ? { delaySeconds } : undefined);
    return true;
  } catch (err) {
    // Not queued: let a later run pick it up.
    await deps.db.prepare("UPDATE held_letters SET state = 'waiting', claim = NULL WHERE submission_id = ? AND claim = ?").bind(submissionId, claim).run();
    throw err;
  }
}

/**
 * The hourly job: gives up on letters held too long, recovers lost resends, and queues
 * one probe per office whose next try is due or whose form has delivered for someone else.
 */
export async function runHeldLetters(deps: HeldDeps): Promise<{ probed: string[]; gaveUp: number }> {
  const now = deps.now?.() ?? Date.now();
  const ts = iso(now);
  await deps.db
    .prepare("UPDATE held_letters SET state = 'waiting', claim = NULL WHERE state = 'sending' AND last_tried_at < ?")
    .bind(iso(now - STUCK_MINUTES * 60_000))
    .run();

  // A backstop: nothing outlives its expiry by more than a week, even a row whose message record is gone.
  await deps.db.prepare("DELETE FROM held_letters WHERE expires_at < ?").bind(iso(now - 7 * 86400_000)).run();
  let gaveUp = 0;
  const expired = (await deps.db.prepare(`${ROW_SQL} WHERE h.state = 'waiting' AND (h.expires_at < ?) LIMIT 50`).bind(ts).all<HeldRow>()).results;
  for (const row of expired) {
    await giveUp(deps, row, await open(deps, row), "expired");
    gaveUp++;
  }
  // Offices that lost their contact form while letters waited.
  const offices = (
    await deps.db
      .prepare(
        `SELECT bioguide_id, min(next_try_at) AS due, max(coalesce(last_tried_at, created_at)) AS checked,
                sum(state = 'sending') AS sending
         FROM held_letters GROUP BY bioguide_id`,
      )
      .all<{ bioguide_id: string; due: string; checked: string; sending: number }>()
  ).results;
  for (const o of offices.filter((x) => noFormOffice(x.bioguide_id))) {
    const rows = (await deps.db.prepare(`${ROW_SQL} WHERE h.bioguide_id = ? AND h.state = 'waiting' LIMIT 50`).bind(o.bioguide_id).all<HeldRow>()).results;
    for (const row of rows) {
      await giveUp(deps, row, await open(deps, row), "no_form");
      gaveUp++;
    }
  }

  const probed: string[] = [];
  for (const o of offices) {
    if (probed.length >= PROBES_PER_RUN) break;
    if (o.sending > 0 || noFormOffice(o.bioguide_id)) continue;
    let due = o.due <= ts;
    if (!due) {
      // Someone's message to this office got through since we last tried: the form likely works again.
      const won = await deps.db
        .prepare("SELECT 1 AS x FROM message_submissions WHERE bioguide_id = ? AND delivery_status = 'success' AND submitted_at > ? LIMIT 1")
        .bind(o.bioguide_id, o.checked)
        .first();
      due = Boolean(won);
    }
    if (!due) continue;
    const probe = await deps.db
      .prepare("SELECT submission_id FROM held_letters WHERE bioguide_id = ? AND state = 'waiting' AND expires_at >= ? ORDER BY created_at LIMIT 1")
      .bind(o.bioguide_id, ts)
      .first<{ submission_id: string }>();
    if (probe && (await claimAndQueue(deps, probe.submission_id))) probed.push(o.bioguide_id);
  }
  return { probed, gaveUp };
}

/** Queues a probe for an office now (admin "Try again now" after a form fix). */
export async function retryOfficeNow(deps: HeldDeps, bioguideId: string): Promise<boolean> {
  const now = iso(deps.now?.() ?? Date.now());
  await deps.db.prepare("UPDATE held_letters SET next_try_at = ? WHERE bioguide_id = ? AND state = 'waiting'").bind(now, bioguideId).run();
  const probe = await deps.db
    .prepare("SELECT submission_id FROM held_letters WHERE bioguide_id = ? AND state = 'waiting' ORDER BY created_at LIMIT 1")
    .bind(bioguideId)
    .first<{ submission_id: string }>();
  return probe ? claimAndQueue(deps, probe.submission_id) : false;
}

/** Queue consumer step for one resend. Returns "retry" only when nothing was recorded and the job should run again. */
export async function processResend(deps: HeldDeps, job: QueuedResend): Promise<"done"> {
  const now = deps.now?.() ?? Date.now();
  const row = await deps.db
    .prepare(`${ROW_SQL} WHERE h.submission_id = ? AND h.state = 'sending' AND h.claim = ?`)
    .bind(job.submissionId, job.claim)
    .first<HeldRow>();
  // Already handled (a repeated queue message, or a newer try took over).
  if (!row) return "done";
  if (row.delivery_status === "success") {
    await deps.db.prepare("DELETE FROM held_letters WHERE submission_id = ?").bind(row.submission_id).run();
    return "done";
  }
  const payload = await open(deps, row);
  if (noFormOffice(row.bioguide_id)) {
    await giveUp(deps, row, payload, "no_form");
    return "done";
  }
  if (!payload) {
    // Sealed with a secret we no longer have: it can never be sent, and we can't tell the sender.
    await deps.db.prepare("DELETE FROM held_letters WHERE submission_id = ?").bind(row.submission_id).run();
    console.error("held letter unreadable", row.submission_id);
    return "done";
  }

  const waitAgain = (next: string, counts: boolean) =>
    deps.db
      .prepare(`UPDATE held_letters SET state = 'waiting', claim = NULL, next_try_at = ?, attempts = attempts + ? WHERE submission_id = ? AND claim = ?`)
      .bind(next, counts ? 1 : 0, row.submission_id, job.claim)
      .run();

  let potc = payload.potc;
  const fill = async (msg: POTCMessage): Promise<DeliveryResult | "unreachable"> => {
    try {
      return await fillOutForm(deps.relay, msg, deps.fetchImpl);
    } catch (err) {
      if (err instanceof RelayUnavailableError) return "unreachable";
      throw err;
    }
  };
  let result = await fill(potc);
  // Nothing was sent (Phantom checks required fields first): the form gained a topic field. Pick one and try once more.
  if (result !== "unreachable" && result.status === "error" && !potc.fields.$TOPIC && deps.topicFor && missingTopic(result.error)) {
    const topic = await deps.topicFor(row.bioguide_id, `${potc.fields.$SUBJECT ?? ""}\n\n${potc.fields.$MESSAGE ?? ""}`).catch(() => undefined);
    if (topic) {
      potc = { ...potc, fields: { ...potc.fields, $TOPIC: topic } };
      result = await fill(potc);
    }
  }
  if (result === "unreachable") {
    // Our relay or Phantom is down: says nothing about the form. Try again in an hour, without using up a try.
    await waitAgain(iso(now + 3600_000), false);
    return "done";
  }
  if (result.status === "success") {
    const r = await deps.db.batch([
      deps.db
        .prepare("UPDATE message_submissions SET delivery_status = 'success', delivery_error = NULL, delivery_url = NULL, topic = coalesce(?, topic) WHERE id = ?")
        .bind(potc.fields.$TOPIC ?? null, row.submission_id),
      deps.db.prepare("DELETE FROM held_letters WHERE submission_id = ? AND claim = ?").bind(row.submission_id, job.claim),
    ]);
    if (r[1].meta.changes) await emailSender(deps, row, (to, name) => deliveredEmail(to, name, row.submitted_at), payload);
    await releaseOffice(deps, row.bioguide_id);
    return "done";
  }
  // Still broken (or the form now has a CAPTCHA nobody can solve in the background).
  if (iso(now) >= row.expires_at) {
    await deps.db.prepare("UPDATE held_letters SET state = 'waiting', claim = NULL WHERE submission_id = ? AND claim = ?").bind(row.submission_id, job.claim).run();
    await giveUp(deps, row, payload, "expired");
    return "done";
  }
  await waitAgain(nextTryAfter(row.attempts + 1, now), true);
  return "done";
}

/** An office's form delivered a held letter: queue the rest of its letters now, a few seconds apart. */
async function releaseOffice(deps: HeldDeps, bioguideId: string) {
  const rest = (
    await deps.db
      .prepare("SELECT submission_id FROM held_letters WHERE bioguide_id = ? AND state = 'waiting' ORDER BY created_at LIMIT ?")
      .bind(bioguideId, RELEASE_PER_PROBE)
      .all<{ submission_id: string }>()
  ).results;
  let i = 0;
  for (const r of rest) {
    // A failed enqueue leaves the letter waiting; the hourly run sees the office deliver again and picks it up.
    if (await claimAndQueue(deps, r.submission_id, i * 15).catch(() => false)) i++;
  }
}

/** Held letters among these submissions, for showing "waiting for a form fix". */
export async function heldIds(db: D1Database, submissionIds: string[]): Promise<Set<string>> {
  if (!submissionIds.length) return new Set();
  const rows = await db
    .prepare(`SELECT submission_id FROM held_letters WHERE submission_id IN (${submissionIds.map(() => "?").join(",")})`)
    .bind(...submissionIds)
    .all<{ submission_id: string }>();
  return new Set(rows.results.map((r) => r.submission_id));
}

/** Waiting letters by office, for /admin/sends. No personal details. */
export async function heldSummary(db: D1Database) {
  return (
    await db
      .prepare(
        `SELECT h.bioguide_id, count(*) AS letters, min(h.created_at) AS oldest, min(h.next_try_at) AS next_try,
                max(h.attempts) AS attempts, sum(h.state = 'sending') AS sending
         FROM held_letters h GROUP BY h.bioguide_id ORDER BY letters DESC, oldest`,
      )
      .all<{ bioguide_id: string; letters: number; oldest: string; next_try: string; attempts: number; sending: number }>()
  ).results;
}

/** The sender changed their mind (from the receipt): delete the letter and its details. */
export async function cancelHeld(db: D1Database, submissionId: string): Promise<boolean> {
  const r = await db.prepare("DELETE FROM held_letters WHERE submission_id = ? AND state = 'waiting'").bind(submissionId).run();
  return r.meta.changes === 1;
}
