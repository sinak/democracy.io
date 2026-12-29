// A batch handoff is never a reason to send again. Only the sender can turn
// an offer into an ordinary queued resend.
import { ownSenderOffice, RECAPTCHA_OFFICES, type POTCMessage } from "@dio/core";
import { openValue, randomToken, sealValue, sha256Hex } from "./crypto.server";
import type { HeldDeps, HeldPayload } from "./held-letters.server";
import { letterStatus, newLetterTag, validLetterTag } from "./potc.server";

const DAY = 86400_000;
const CHECKS_PER_RUN = 100;
const CHECK_BUDGET_MS = 4 * 60_000;
// No record means nothing if Phantom has cleared its records. A letter can't be delivered before the first
// batch after its handoff, so older deliveries still on record show that its own would be too.
// Phantom records nothing for over half of Senate offices, so a wide net is needed. A few old records
// can survive a clearing, so one isn't enough.
const CONTROLS_TRIED = 10;
const CONTROLS_NEEDED = 2;
const iso = (ms: number) => new Date(ms).toISOString();
const nowOf = (deps: HeldDeps) => deps.now?.() ?? Date.now();
export const BATCH_STATES = "('watching', 'offered', 'missing')";
export function expireBatchCopies(db: D1Database, ts: string) {
  return db.prepare(`DELETE FROM held_letters WHERE (state IN ${BATCH_STATES} OR state = 'captcha') AND expires_at <= ?`).bind(ts);
}

export const TEST_SUBJECT = /^\s*TEST - please ignore/i;

// A batch office can also hand off after a CAPTCHA. Keep that payload only
// while the receipt works, then start the three days when it's handed off.
export async function saveBatchCopy(
  db: D1Database, write: D1PreparedStatement, id: string, potc: POTCMessage, secret?: string, captcha = false,
) {
  if (secret && !TEST_SUBJECT.test(potc.fields.$SUBJECT ?? "")) {
    try {
      const payload = await sealValue(secret, "held-letter", { potc }, id);
      const now = Date.now();
      const [result] = await db.batch([write, db.prepare(
        `INSERT OR REPLACE INTO held_letters
           (submission_id, bioguide_id, payload, state, next_try_at, created_at, outcome_at, expires_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
      ).bind(id, potc.bio_id, payload, captcha ? "captcha" : "watching", iso(now), iso(now), captcha ? null : iso(now),
        iso(now + (captcha ? 6 * 3600_000 : 3 * DAY)))]);
      return result.meta.changes;
    } catch {
      // Never lose the handoff or leave an overlapping hold eligible for a probe.
    }
  }
  const [result] = await db.batch([write, db.prepare("DELETE FROM held_letters WHERE submission_id = ? AND changes() = 1").bind(id)])
    .catch(async () => [await write.run()]);
  return result.meta.changes;
}

interface BatchRow {
  submission_id: string;
  bioguide_id: string;
  campaign_tag: string;
  submitted_at: string;
  payload: string;
  outcome_at: string;
  state: string;
  resent: number;
}

const CONFIRMED = "EXISTS (SELECT 1 FROM message_submissions WHERE id = ?1 AND campaign_tag = ?3 AND delivery_status = 'success')";

async function confirm(deps: HeldDeps, row: Pick<BatchRow, "submission_id" | "campaign_tag">) {
  const { db } = deps;
  // A late lookup mustn't confirm the next try or consume its copy.
  const [result] = await db.batch([
    db.prepare(`UPDATE message_submissions SET delivery_status = 'success', delivery_error = NULL
      WHERE id = ?1 AND campaign_tag = ?2 AND delivery_status = 'queued_an'
        AND EXISTS (SELECT 1 FROM held_letters WHERE submission_id = ?1 AND state IN ${BATCH_STATES} AND expires_at > ?3)`)
      .bind(row.submission_id, row.campaign_tag, iso(nowOf(deps))),
    // Someone still owed the outcome of a held letter hears that it was delivered, not that it's on its way.
    db.prepare(`UPDATE held_letters SET state = 'notifying', notify = 'delivered', outcome_at = ?2, next_try_at = ?2
      WHERE submission_id = ?1 AND state = 'watching' AND notify = 'queued_an' AND ${CONFIRMED}`).bind(row.submission_id, iso(nowOf(deps)), row.campaign_tag),
    db.prepare(`DELETE FROM held_letters WHERE submission_id = ?1 AND state IN ${BATCH_STATES} AND ${CONFIRMED.replace("?3", "?2")}`)
      .bind(row.submission_id, row.campaign_tag),
  ]);
  return result.meta.changes === 1;
}

// Batches start about 20 minutes past 00, 06, 12 and 18 UTC and take up to 25. If they follow US time they'll
// start an hour earlier in summer. So any time from 45 minutes before those hours to 75 after may be in a batch.
export function firstPossibleBatch(handoff: number) {
  const interval = 6 * 3600_000;
  const early = 45 * 60_000;
  const start = Math.floor((handoff + early) / interval) * interval - early;
  return handoff < start + 2 * 3600_000 ? handoff : start + interval;
}

export async function checkBatchLetters(deps: HeldDeps, now: number) {
  const { db } = deps;
  const deadline = Date.now() + CHECK_BUDGET_MS;
  const { results } = await db.prepare(
    `SELECT h.submission_id, h.bioguide_id, h.state, h.resent, h.outcome_at, h.payload, m.submitted_at, m.campaign_tag
     FROM held_letters h JOIN message_submissions m ON m.id = h.submission_id
     WHERE h.state IN ${BATCH_STATES} AND h.expires_at > ? AND m.delivery_status = 'queued_an'
     ORDER BY coalesce(h.last_tried_at, h.outcome_at), h.last_tried_at LIMIT ?`,
  ).bind(iso(now), CHECKS_PER_RUN).all<BatchRow>();

  const controls = new Map<string, Promise<boolean | null>>();
  let offices: Promise<string> | undefined;
  let failed = false;
  let answered = false;
  async function passesControl(row: BatchRow) {
    if (!deps.senateOffices) return false;
    offices ??= deps.senateOffices().then(ids => JSON.stringify(ids.filter(id =>
      !ownSenderOffice(id, deps.relay.ownOffices) && !RECAPTCHA_OFFICES.includes(id))));
    const senate = await offices;
    if (senate === "[]") return false;
    // Each try of a held letter could have been handed off under the same tag, so count from the first.
    // Only a resend the sender asked for has a new tag.
    const limit = firstPossibleBatch(Date.parse(row.resent ? row.outcome_at : row.submitted_at));
    const candidates = await db.prepare(
      `SELECT campaign_tag, bioguide_id FROM message_submissions INDEXED BY message_submissions_submitted_at_idx
       WHERE submitted_at >= ?1 AND submitted_at < ?2 AND delivered_at < ?2
         AND delivery_status = 'success' AND campaign_tag != ?3 AND bioguide_id IN (SELECT value FROM json_each(?4))
         AND length(campaign_tag) BETWEEN 34 AND 73 AND substr(campaign_tag, -33, 1) = '-'
       ORDER BY delivered_at DESC LIMIT ?5`,
    ).bind(iso(limit - 6 * DAY), iso(limit), row.campaign_tag, senate, CONTROLS_TRIED).all<{ campaign_tag: string; bioguide_id: string }>();
    let recorded = 0;
    for (const { campaign_tag: tag, bioguide_id: office } of candidates.results) {
      if (!validLetterTag(tag)) continue;
      const key = `${office}:${tag}`;
      if (!controls.has(key)) controls.set(key, letterStatus(deps.relay, tag, office, deps.fetchImpl));
      if (await controls.get(key) && ++recorded === CONTROLS_NEEDED) return true;
    }
    return false;
  }

  async function check(row: BatchRow) {
    // Advance even on a failed lookup so an outage can't strand the rest.
    const took = await db.prepare(
      `UPDATE held_letters SET last_tried_at = ? WHERE submission_id = ? AND state IN ${BATCH_STATES}
         AND outcome_at = ? AND (last_tried_at IS NULL OR last_tried_at < ?)`,
    ).bind(iso(now), row.submission_id, row.outcome_at, iso(now)).run();
    if (!took.meta.changes || !validLetterTag(row.campaign_tag)) return;
    const payload = await openValue<HeldPayload>(deps.secret, "held-letter", row.payload, row.submission_id);
    if (payload?.potc.campaign_tag !== row.campaign_tag) return;
    const success = await letterStatus(deps.relay, row.campaign_tag, row.bioguide_id, deps.fetchImpl);
    if (success === null) {
      failed = true;
      return;
    }
    answered = true;
    if (success) {
      await confirm(deps, row);
      return;
    }
    const overdue = Date.parse(row.outcome_at) <= now - DAY;
    if (row.state !== "watching" || !overdue || !await passesControl(row)) return;
    await db.prepare(
      `UPDATE held_letters SET state = ?, notify = ?, next_try_at = ?
       WHERE submission_id = ? AND state = 'watching' AND outcome_at = ? AND expires_at > ?`,
    ).bind(row.resent ? "missing" : "offered", row.resent ? "missing" : "offer", iso(now),
      row.submission_id, row.outcome_at, iso(nowOf(deps))).run();
  }

  async function worker() {
    while (results.length && Date.now() < deadline) {
      const row = results.shift()!;
      await check(row);
    }
  }
  const runs = await Promise.allSettled([worker(), worker(), worker()]);
  for (const run of runs) if (run.status === "rejected") throw run.reason;
  await deps.batchAlerts?.(failed && !answered, now);
}

const OFFER = `FROM held_letters h JOIN message_submissions m ON m.id = h.submission_id
  WHERE h.state = 'offered' AND h.token_hash = ? AND h.expires_at > ? AND m.delivery_status = 'queued_an'`;

export async function readOffer(deps: HeldDeps, token: string) {
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  return deps.db.prepare(`SELECT m.recipient_name, h.expires_at ${OFFER}`)
    .bind(await sha256Hex(token), iso(nowOf(deps))).first<{ recipient_name: string; expires_at: string }>();
}

export async function acceptOffer(deps: HeldDeps, token: string) {
  if (!/^[0-9a-f]{64}$/.test(token)) return "gone";
  const { db } = deps;
  const hash = await sha256Hex(token);
  const row = await db.prepare(`SELECT h.submission_id, h.bioguide_id, h.payload, m.campaign_tag ${OFFER}`)
    .bind(hash, iso(nowOf(deps))).first<Pick<BatchRow, "submission_id" | "bioguide_id" | "payload" | "campaign_tag">>();
  if (!row) return "gone";
  const arrived = await letterStatus(deps.relay, row.campaign_tag, row.bioguide_id, deps.fetchImpl);
  if (arrived === null) return "later";
  if (arrived) return await confirm(deps, row) ? "arrived" : "gone";
  const id = row.submission_id;
  const payload = await openValue<HeldPayload>(deps.secret, "held-letter", row.payload, id);
  if (!payload || !deps.queue) return "later";
  const tag = newLetterTag();
  const sealed = await sealValue(deps.secret, "held-letter", { potc: { ...payload.potc, campaign_tag: tag } }, id);
  const claim = randomToken(12);
  const now = iso(nowOf(deps));
  const [taken] = await db.batch([
    db.prepare(`UPDATE held_letters SET state = 'queued', token_hash = NULL, claim = ?, queued_at = ?, payload = ?,
       resent = 1, notify = NULL, outcome_at = NULL, last_tried_at = NULL, attempts = 0
       WHERE submission_id = ? AND state = 'offered' AND token_hash = ? AND expires_at > ?`)
      .bind(claim, now, sealed, id, hash, now),
    db.prepare(`UPDATE message_submissions SET campaign_tag = ?, delivery_status = 'error', delivery_error = NULL
       WHERE id = ? AND changes() = 1`).bind(tag, id),
  ]);
  if (!taken.meta.changes) return "gone";
  try {
    await deps.queue.send({ kind: "resend", submissionId: id, claim });
  } catch {
    // The sender authorized this try. Let cron pick it up if the queue refused it.
    await db.prepare(`UPDATE held_letters SET state = 'waiting', claim = NULL, queued_at = NULL, next_try_at = ?
      WHERE submission_id = ? AND state = 'queued' AND claim = ?`).bind(now, id, claim).run();
  }
  return "queued";
}
