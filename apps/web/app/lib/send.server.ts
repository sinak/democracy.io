// Delivers a message to each chosen office. The person is present, so we try
// right away (an office may ask for a CAPTCHA they need to solve). If the relay
// or Phantom is briefly down, the delivery goes to a Cloudflare Queue and is
// retried in the background.
import { cleanFormField, makePOTCMessage, noFormOffice, officeSubject, ownSenderOffice, phantomHandsOff, type Legislator, type MessageSender, type POTCMessage, type ServerCampaign } from "@dio/core";
import type { VerifiedAddress } from "./address.server";
import { saveBatchCopy } from "./batch-letters.server";
import { newLetterTag, validLetterTag, fillOutCaptcha, fillOutForm, pinSender, RelayUnavailableError, type DeliveryResult, type RelayConfig } from "./potc.server";
import { claimSend, releaseSend, type SendGuard } from "./send-claims.server";
import { CANCELLED_PREFIX, holdable, holdStatement } from "./held-letters.server";
import { cleanSigner, letterBody, placeLine, storedBody, substantive } from "./letter";
import { NOT_SENT, senderOutcome } from "./message-copy";

import { fillFields, type OfficeFields } from "./office-fields";
import { MAX_MESSAGE, MAX_NAME, MAX_SUBJECT } from "./constants";
export { MAX_MESSAGE, MAX_SUBJECT };

export interface Recipient {
  bioguideId: string;
  recipientName: string;
  /** The House rejects very short subjects, so they're lengthened for it (officeSubject in @dio/core). */
  chamber: Legislator["chamber"];
  /** e.g. "Dear Senator Schiff," */
  greeting: string;
  topic?: string;
  fields?: OfficeFields;
}

export interface CampaignRef extends ServerCampaign {
  campaignId: string;
  letterVersionId: string;
  personalization: "written" | "added" | "changed";
}

export interface SendRequest {
  address: VerifiedAddress;
  sender: MessageSender;
  subject: string;
  message: string;
  recipients: Recipient[];
  campaign?: CampaignRef | null;
  userId?: string | null;
  issueId?: string | null;
  isPublic?: boolean;
  publicSignature?: string | null;
  endpoint: string;
  requestIpHash?: string | null;
}

export interface QueuedDelivery {
  kind: "deliver";
  via?: "sender";
  submissionId: string;
  potc: POTCMessage;
}

export interface SendOutcome {
  submissionId: string;
  bioguideId: string;
  recipientName: string;
  /** Held letters wait for another try after a form error or outage. */
  status: DeliveryResult["status"] | "queued" | "held";
  outage?: boolean;
  captchaUrl?: string;
  error?: string;
  /** The office may have it, but we couldn't record it: there's nothing to copy, claim or list in history. */
  unsaved?: true;
  /** An earlier send has the letter but left no record. One can still appear under this ID until this time (ms). */
  pendingUntil?: number;
  /** An earlier send's letter: in nobody's history, or in the history of an account other than this request's. */
  reused?: "unowned" | "owned";
}

export interface SendDeps {
  db: D1Database;
  relay: RelayConfig;
  queue?: { send(body: QueuedDelivery, opts?: { delaySeconds?: number }): Promise<void> };
  defaultCampaignTag: string;
  fetchImpl?: typeof fetch;
  /**
   * Picks a topic for an office whose form turned out to need one we didn't send
   * (Phantom answers "Missing parameters ($TOPIC)"). One more try is made with it.
   */
  topicFor?: TopicPicker;
  /** Encrypt the sender's details while a letter waits for another try. */
  hold?: { secret: string };
  /** Reuse the result for an hour and while delivery is pending in the queue or on hold. */
  guard?: SendGuard;
}

/** Picks an office's topic option for a message, from a fresh look at its form. */
export type TopicPicker = (bioguideId: string, text: string, relay: RelayConfig, fetchImpl?: typeof fetch) => Promise<string | undefined>;

/** Phantom's answer when a required field wasn't sent, e.g. "Missing parameters ($TOPIC). See /senate/SWA03/fields ...". */
export function missingTopic(error: string | undefined): boolean {
  return Boolean(error && /^Missing parameters \([^)]*\$TOPIC\b/.test(error));
}

export function validateSend(req: Pick<SendRequest, "subject" | "message" | "sender"> & { recipients: unknown[] }): string[] {
  const errors: string[] = [];
  const subject = cleanFormField("$SUBJECT", req.subject);
  const signer = cleanSigner(req.sender);
  const email = cleanFormField("$EMAIL", req.sender.email);
  if (!req.recipients.length) errors.push("Choose at least one legislator.");
  if (!subject.trim()) errors.push("Add a subject.");
  if (subject.length > MAX_SUBJECT) errors.push(`Keep the subject under ${MAX_SUBJECT} characters.`);
  // Placeholders alone ("[Your full name]") aren't a message.
  // Read it as typed, like the preview and the stored copy, then count what cleaning leaves.
  if (cleanFormField("$MESSAGE", substantive(req.message, req.sender)).trim().length < 10) errors.push("Write a message (at least a sentence).");
  if (req.message.length > MAX_MESSAGE) errors.push(`Keep the message under ${MAX_MESSAGE.toLocaleString("en-US")} characters.`);
  if (!signer.firstName || !signer.lastName) errors.push("Add your first and last name.");
  // The name signs the letter; office forms take short names.
  else if (signer.firstName.length > MAX_NAME || signer.lastName.length > MAX_NAME) errors.push(`Keep your first and last name under ${MAX_NAME} characters each.`);
  if (email !== req.sender.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push("Add a valid email address.");
  if (req.sender.phone && req.sender.phone.replace(/\D/g, "").length < 10) errors.push("Phone numbers need 10 digits.");
  return errors;
}

export function formatPhone(raw: string | undefined): { phone?: string; parenPhone?: string } {
  const d = (raw ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  if (d.length !== 10) return {};
  return { phone: `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`, parenPhone: `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` };
}

// A database error message can contain part of the letter.
export function logSendError(message: string, office: string, err: unknown) {
  console.error(message, office, err instanceof Error ? err.name : "Unknown");
}

const NOT_SAVED = "Could not save submission";

/** Tries a write three times. False (and a log line with no personal details) if it never worked. */
export async function saveWithRetry(failure: string, office: string, write: () => Promise<unknown>) {
  for (let attempt = 0; ; attempt++) {
    try {
      await write();
      return true;
    } catch (err) {
      if (attempt === 2) {
        logSendError(failure, office, err);
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}

export async function sendMessages(req: SendRequest, deps: SendDeps): Promise<SendOutcome[]> {
  const batchId = crypto.randomUUID();
  const outcomes: SendOutcome[] = req.recipients.map(({ bioguideId, recipientName }) => ({
    submissionId: crypto.randomUUID(), bioguideId, recipientName, status: "error",
  }));
  let started = false;
  const results = await Promise.allSettled(
    req.recipients.map(async (r, i) => {
      const outcome = outcomes[i];
      const { submissionId } = outcome;
      // The office gets the greeting, their text and a signed closing with their name and city;
      // we keep only the greeting and their text (lib/letter.ts), never the signature.
      const message = fillFields(req.message, r.fields);
      const subject = fillFields(req.subject.trim(), r.fields);
      // What the office is sent; the row keeps the subject as the person wrote it.
      const sentSubject = officeSubject(subject, r.chamber);
      const body = storedBody(r.greeting, message, req.sender);
      const signedBody = letterBody(r.greeting, message, req.sender, placeLine(req.address.components, req.address.state));
      const campaignTag = newLetterTag(deps.defaultCampaignTag);
      let topic = r.topic;
      const build = () =>
        makePOTCMessage(
          {
            bioguideId: r.bioguideId,
            topic,
            subject: sentSubject,
            message: signedBody,
            sender: req.sender,
            canonicalAddress: req.address,
          },
          req.campaign ?? null,
          campaignTag,
        );
      let potc = build();
      const via = ownSenderOffice(r.bioguideId, deps.relay.ownOffices) ? "sender" : undefined;
      // What the row says if this letter can't be queued after all.
      let unavailable: RelayUnavailableError | undefined;
      const attempt = async (): Promise<DeliveryResult | { status: "queued" }> => {
        try {
          return await fillOutForm(deps.relay, potc, submissionId, deps.fetchImpl);
        } catch (err) {
          if (err instanceof RelayUnavailableError && err.retryable && deps.queue) {
            unavailable = err;
            return { status: "queued" };
          }
          return { status: "error", error: (err as Error).message };
        }
      };
      const claim = deps.guard && await claimSend(deps.db, deps.guard, req, outcome, sentSubject, signedBody, via === "sender");
      started = true;
      if (claim?.previous) {
        outcomes[i] = claim.previous;
        return;
      }
      try {
        let result = await attempt();
        // Phantom checks required fields before it fills anything, so this answer means nothing was sent.
        if (result.status === "error" && !topic && deps.topicFor && missingTopic(result.error)) {
          try {
            topic = await deps.topicFor(r.bioguideId, `${subject}\n\n${message}`, deps.relay, deps.fetchImpl);
          } catch (err) {
            // The office's form can't be read right now: let the queue pick the topic later.
            if (err instanceof RelayUnavailableError && err.retryable && deps.queue) result = { status: "queued" };
            // Otherwise record why we couldn't pick one, so triage doesn't blame the office's form.
            else if (err instanceof RelayUnavailableError) result = { status: "error", error: err.message.startsWith("Form lookup") ? err.message : `Form lookup failed: ${err.message}` };
          }
          if (topic) {
            potc = build();
            result = await attempt();
          }
        }
        const deliveredAt = result.status === "success" ? new Date().toISOString() : null;
        const held = result.status === "error" && Boolean(deps.hold?.secret) && holdable(r.bioguideId, result.error, subject, deps.relay.ownOffices);
        // Retry only the write. The signed receipt can carry the outcome without a row.
        const saved = await saveWithRetry(NOT_SAVED, r.bioguideId, async () => {
          const insert = deps.db
            .prepare(
              `INSERT INTO message_submissions (
                 id, batch_id, endpoint, request_ip_hash, bioguide_id, recipient_name, topic, subject, message_body,
                 subject_length, message_length, state_abbreviation, district, county, campaign_tag, campaign_uuid,
                 campaign_org_name, campaign_org_url, delivery_status, delivered_at, delivery_url, delivery_uid, delivery_error,
                 user_id, campaign_id, letter_version_id, issue_id, is_public, public_signature, moderation_status, personalization
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (id) DO NOTHING`,
            )
            .bind(
              submissionId,
              batchId,
              req.endpoint,
              req.requestIpHash ?? null,
              r.bioguideId,
              r.recipientName,
              topic ?? null,
              subject,
              body,
              subject.length,
              body.length,
              req.address.state,
              req.address.district,
              req.sender.county ?? req.address.county ?? null,
              potc.campaign_tag,
              req.campaign?.cwcCampaignUuid ?? null,
              req.campaign?.orgName ?? null,
              req.campaign?.orgUrl ?? null,
              result.status,
              deliveredAt,
              "captchaUrl" in result ? (result.captchaUrl ?? null) : null,
              "uid" in result ? (result.uid ?? null) : null,
              result.status === "queued" ? unavailable?.message ?? null : result.error ?? null,
              req.userId ?? null,
              req.campaign?.campaignId ?? null,
              req.campaign?.letterVersionId ?? null,
              req.issueId ?? null,
              req.isPublic ? 1 : 0,
              req.isPublic ? (req.publicSignature ?? null) : null,
              req.isPublic ? "pending" : null,
              req.campaign?.personalization ?? null,
            );
          // The row keeps delivery_status 'error' while held, so nothing counts it as sent until a resend succeeds.
          if (held) await deps.db.batch([insert, await holdStatement(deps.db, deps.hold!.secret, submissionId, potc, Date.now(), via)]);
          else if (result.status === "queued_an" || (result.status === "captcha_needed" && phantomHandsOff(r.bioguideId, deps.relay.ownOffices))) {
            await saveBatchCopy(deps.db, insert, submissionId, potc, deps.hold?.secret, result.status === "captcha_needed");
          } else await insert.run();
        });
        if (!saved) {
          outcome.unsaved = true;
          if (held || result.status === "captcha_needed") return;
        }
        if (result.status === "queued") {
          // Only queue a letter we have a row for. Without one the queue can't tell it was already sent,
          // and nobody would ever learn how it went.
          // A failed enqueue is this office's error only: the others' outcomes must still be recorded and shown.
          try {
            if (!saved) throw new Error("not saved");
            await deps.queue!.send({ kind: "deliver", submissionId, potc, via }, { delaySeconds: 60 });
            if (unavailable?.outage) outcome.outage = true;
          } catch (err) {
            // Our sender may have submitted it before we lost its answer: keep that, so the person isn't told it failed.
            const error = via && unavailable && senderOutcome(unavailable.message) ? unavailable.message : `queue_failed: ${(err as Error).message}`.slice(0, 300);
            result = { status: "error", error };
            if (saved) {
              await saveWithRetry(NOT_SAVED, r.bioguideId, () =>
                deps.db.prepare("UPDATE message_submissions SET delivery_status = 'error', delivery_error = ? WHERE id = ?").bind(error, submissionId).run());
            }
          }
        }
        outcome.status = held ? "held" : result.status;
        if (result.status === "captcha_needed") outcome.captchaUrl = result.captchaUrl;
        if (result.status === "error") outcome.error = result.error;
      } finally {
        // Release only after recording the failure. A lost success or uncertain submit must stay claimed.
        if (claim?.key && outcome.status === "error" && senderOutcome(outcome.error) !== "submitted_unconfirmed") {
          await releaseSend(deps.db, claim.key, outcome);
        }
      }
    }),
  );
  // A preparation failure can release a confirmation link only if no office was tried.
  results.forEach((result, i) => {
    if (result.status === "rejected") {
      if (!started) throw result.reason;
      logSendError("Could not send to office", outcomes[i].bioguideId, result.reason);
    }
  });
  return outcomes;
}

/** Solves an office's CAPTCHA for a submission that belongs to this batch. */
export async function solveCaptcha(
  deps: Pick<SendDeps, "db" | "relay" | "fetchImpl">,
  submissionId: string,
  answer: string,
): Promise<DeliveryResult & { transient?: boolean }> {
  const row = await deps.db
    .prepare("SELECT bioguide_id, delivery_uid, delivery_status FROM message_submissions WHERE id = ?")
    .bind(submissionId)
    .first<{ bioguide_id: string; delivery_uid: string | null; delivery_status: string }>();
  if (!row?.delivery_uid || row.delivery_status !== "captcha_needed") return { status: "error", error: "Nothing to solve." };
  if (noFormOffice(row.bioguide_id)) {
    await deps.db
      .prepare("UPDATE message_submissions SET delivery_status = 'error', delivery_error = 'no_contact_form' WHERE id = ?")
      .bind(submissionId)
      .run();
    return { status: "error", error: "This office no longer has a contact form we can deliver to." };
  }
  let result: DeliveryResult;
  try {
    result = await fillOutCaptcha(deps.relay, { bioguideId: row.bioguide_id, uid: row.delivery_uid, answer: answer.trim() }, deps.fetchImpl);
  } catch (err) {
    // The relay is unreachable: the office's session may still be alive, so let them retry.
    return { status: "error", error: (err as Error).message, transient: true };
  }
  // The office has answered: a failed write must not turn that into an error page. The new receipt carries the outcome.
  if (result.status === "success" || result.status === "queued_an") {
    const now = Date.now();
    await saveWithRetry(NOT_SAVED, row.bioguide_id, () => {
      const write = deps.db.prepare("UPDATE message_submissions SET delivery_status = ?, delivered_at = ?, delivery_url = NULL, delivery_uid = NULL, delivery_error = ? WHERE id = ? AND delivery_status = 'captcha_needed'")
        .bind(result.status, result.status === "success" ? new Date(now).toISOString() : null, result.error ?? null, submissionId);
      const copy = result.status === "queued_an"
        ? deps.db.prepare("UPDATE held_letters SET state = 'watching', outcome_at = ?, expires_at = ? WHERE submission_id = ? AND state = 'captcha' AND changes() = 1")
          .bind(new Date(now).toISOString(), new Date(now + 3 * 86400_000).toISOString(), submissionId)
        : deps.db.prepare("DELETE FROM held_letters WHERE submission_id = ? AND state = 'captcha'").bind(submissionId);
      return deps.db.batch([write, copy]).catch(() => write.run());
    });
  } else if (result.status === "captcha_needed") {
    // A wrong answer gets a fresh CAPTCHA image.
    const saved = await saveWithRetry(NOT_SAVED, row.bioguide_id, () => deps.db
      .prepare("UPDATE message_submissions SET delivery_url = ?, delivery_uid = ? WHERE id = ?")
      .bind(result.captchaUrl ?? null, result.uid ?? row.delivery_uid, submissionId)
      .run());
    // Without the new ID, an answer to the new image would go to the old one.
    if (!saved) return { status: "error", error: "captcha_failed" };
  } else {
    // The office's form rejected it (for example, its CAPTCHA session expired). Stop counting it as delivered.
    // A second press can lose its session because the first one worked: never overwrite that.
    await saveWithRetry(NOT_SAVED, row.bioguide_id, () => deps.db.batch([
      deps.db.prepare("UPDATE message_submissions SET delivery_status = 'error', delivery_error = ? WHERE id = ? AND delivery_status = 'captcha_needed'")
        .bind(result.error ?? "captcha_failed", submissionId),
      deps.db.prepare("DELETE FROM held_letters WHERE submission_id = ? AND state = 'captcha'").bind(submissionId),
    ]));
  }
  if (result.error === "captcha_required") return { status: "error", error: NOT_SENT.captcha_required.note };
  return result;
}

export const MAX_QUEUE_ATTEMPTS = 8;
const SENDER_PENDING = "Sender retry pending";

/** Queue consumer step for one delivery. Returns "retry" to ask the queue to try again later. */
export async function processQueuedDelivery(
  deps: Pick<SendDeps, "db" | "relay" | "fetchImpl" | "topicFor" | "hold">,
  job: QueuedDelivery,
  attempt: number,
): Promise<"done" | "retry"> {
  // Queue deliveries can repeat (at-least-once); never send twice once an attempt succeeded.
  const current = await deps.db
    .prepare("SELECT delivery_status, delivery_error, topic, campaign_tag FROM message_submissions WHERE id = ?")
    .bind(job.submissionId)
    .first<{ delivery_status: string; delivery_error: string | null; topic: string | null; campaign_tag: string | null }>();
  // No row: the person wasn't told it's on its way, and we couldn't tell whether it had already gone.
  if (current?.delivery_status !== "queued") return "done";
  // The office lost its contact form while this waited: don't hand it to Phantom.
  if (noFormOffice(job.potc.bio_id)) {
    await deps.db
      .prepare("UPDATE message_submissions SET delivery_status = 'error', delivery_error = 'no_contact_form' WHERE id = ?")
      .bind(job.submissionId)
      .run();
    return "done";
  }
  let result: DeliveryResult;
  let topic: string | undefined;
  // A job queued on Phantom can switch to our sender. Pin it before the call
  // in case we lose the reply and the office rolls back before the next try.
  const pinned = job.via === "sender" || current?.delivery_error === SENDER_PENDING;
  const relay = pinned ? pinSender(deps.relay, job.potc.bio_id) : deps.relay;
  const own = ownSenderOffice(job.potc.bio_id, relay.ownOffices);
  if (own && !pinned) {
    const saved = await deps.db.prepare("UPDATE message_submissions SET delivery_error = ? WHERE id = ? AND delivery_status = 'queued'")
      .bind(SENDER_PENDING, job.submissionId).run();
    if (!saved.meta.changes) return "done";
  }
  // A topic an earlier attempt picked is on the row (the queue message itself can't change).
  const f = job.potc.fields;
  let potc = !f.$TOPIC && current?.topic ? { ...job.potc, fields: { ...f, $TOPIC: current.topic } } : job.potc;
  if (!validLetterTag(potc.campaign_tag)) {
    // Queue messages are immutable. Reuse a replacement saved by an earlier try.
    const tag = validLetterTag(current.campaign_tag) ? current.campaign_tag : newLetterTag();
    const updated = await deps.db.prepare("UPDATE message_submissions SET campaign_tag = ? WHERE id = ? AND delivery_status = 'queued'")
      .bind(tag, job.submissionId).run();
    if (!updated.meta.changes) return "done";
    potc = { ...potc, campaign_tag: tag };
  }
  let outage = false;
  const fill = async (msg: POTCMessage): Promise<DeliveryResult | "retry"> => {
    try {
      return await fillOutForm(relay, msg, job.submissionId, deps.fetchImpl);
    } catch (err) {
      if (err instanceof RelayUnavailableError && err.retryable && attempt < MAX_QUEUE_ATTEMPTS) return "retry";
      outage = err instanceof RelayUnavailableError && !!err.outage;
      return { status: "error", error: (err as Error).message };
    }
  };
  const first = await fill(potc);
  if (first === "retry") return "retry";
  result = first;
  // Nothing was sent (Phantom checks required fields first); pick the topic and try again.
  if (result.status === "error" && !potc.fields.$TOPIC && deps.topicFor && missingTopic(result.error)) {
    try {
      topic = await deps.topicFor(job.potc.bio_id, `${f.$SUBJECT ?? ""}\n\n${f.$MESSAGE ?? ""}`, relay, deps.fetchImpl);
    } catch (err) {
      // Anything but an unreadable form (a D1 hiccup, say) goes to the Worker's own retry.
      if (!(err instanceof RelayUnavailableError)) throw err;
      // The form can't be read right now: the queue tries again later.
      if (err.retryable && attempt < MAX_QUEUE_ATTEMPTS) return "retry";
      // Out of tries: record the lookup failure, not Phantom's "missing topic", which would blame the office's form.
      result = { status: "error", error: err.message.startsWith("Form lookup") ? err.message : `Form lookup failed: ${err.message}` };
    }
    if (topic) {
      // Outside any catch: if this write fails, the Worker retries the whole job, and nothing has been sent yet.
      await deps.db.prepare("UPDATE message_submissions SET topic = ? WHERE id = ?").bind(topic, job.submissionId).run();
      const second = await fill({ ...potc, fields: { ...potc.fields, $TOPIC: topic } });
      if (second === "retry") return "retry";
      result = second;
    }
  }
  // Nobody is there to solve a CAPTCHA in the background; record it so the
  // sender can be told to use the office's own form.
  const status = result.status === "captcha_needed" ? "error" : result.status;
  const deliveredAt = status === "success" ? new Date().toISOString() : null;
  const error = result.status === "captcha_needed" ? "captcha_after_retry" : (result.error ?? null);
  // Retry the write, never the POST. An overlapping failure may already have made a hold.
  const stop = status === "success" || status === "queued_an" || error === "submitted_unconfirmed";
  const hold = !stop && deps.hold?.secret && holdable(job.potc.bio_id, error, f.$SUBJECT, relay.ownOffices, outage) ? deps.hold.secret : null;
  const saved = await saveWithRetry(NOT_SAVED, job.potc.bio_id, async () => {
    const update = deps.db.prepare(
      `UPDATE message_submissions SET delivery_status = ?, delivered_at = ?, delivery_error = ?, topic = coalesce(?, topic), campaign_tag = ?
       WHERE id = ? AND (delivery_status = 'queued' OR (? AND delivery_status = 'error' AND (delivery_error LIKE ? OR EXISTS
         (SELECT 1 FROM held_letters WHERE submission_id = message_submissions.id AND state IN ('waiting', 'queued', 'sending')))))`,
    ).bind(status, deliveredAt, error, topic ?? null, potc.campaign_tag, job.submissionId, stop ? 1 : 0, status === "queued_an" ? null : `${CANCELLED_PREFIX}%`);
    const sent = topic ? { ...potc, fields: { ...potc.fields, $TOPIC: topic } } : potc;
    if (status === "queued_an") {
      // A late handoff can replace an outage hold, but never recreate a cancelled copy.
      if (!await saveBatchCopy(deps.db, update, job.submissionId, sent, deps.hold?.secret)) {
        await deps.db.prepare(`UPDATE message_submissions SET delivery_status = 'queued_an', delivery_error = ?
          WHERE id = ? AND delivery_status = 'error' AND delivery_error LIKE ?`).bind(error, job.submissionId, `${CANCELLED_PREFIX}%`).run();
      }
    } else if (stop) {
      await deps.db.batch([update, deps.db.prepare("DELETE FROM held_letters WHERE submission_id = ? AND changes() = 1").bind(job.submissionId)]);
    } else if (hold) {
      await deps.db.batch([update, await holdStatement(deps.db, hold, job.submissionId, sent, Date.now(), own ? "sender" : undefined, error)]);
    } else {
      await update.run();
    }
  });
  // Nothing went out, so the queue can safely run the job again. Otherwise we'd lose the letter.
  if (!saved && !stop) throw new Error(NOT_SAVED);
  return "done";
}
