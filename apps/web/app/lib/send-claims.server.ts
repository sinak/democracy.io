import { cleanFormField } from "@dio/core";
import { fingerprint } from "./crypto.server";
import { heldStatusSql } from "./held-letters.server";
import { cleanSigner } from "./letter";
import { relayOutage } from "./message-copy";
import { logSendError, saveWithRetry, type SendOutcome, type SendRequest } from "./send.server";

const CLAIM_MS = 3600_000;
const WAIT_MS = 95_000;
const ATTEMPT_MS = 220_000;
const FIRST_POLL_MS = 500;
const MAX_POLL_MS = 2_000;
const MAX_CLAIM_TRIES = 4;

// Allow a day for queue retries, then stop blocking a fresh send if the job was lost.
export const EXPIRED_CLAIM = `send_claims.expires_at <= ?1
  AND NOT EXISTS (SELECT 1 FROM message_submissions WHERE id = send_claims.submission_id AND delivery_status = 'queued'
                  AND julianday(submitted_at) > julianday(?1) - 1)
  AND NOT EXISTS (SELECT 1 FROM held_letters WHERE submission_id = send_claims.submission_id AND state IN ('waiting', 'queued', 'sending'))`;

export interface SendGuard {
  secret: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface Claim {
  submission_id: string;
  expires_at: string;
}

interface Submission {
  status: string | null;
  owner: string | null;
  delivery_url: string | null;
  delivery_uid: string | null;
  delivery_error: string | null;
  user_id: string | null;
}

function claimKey(secret: string, { sender, address }: SendRequest, office: string, subject: string, body: string) {
  // Require the same street even for a public campaign template. The unit may be omitted on a retry.
  const c = address.components;
  const street = [c.primaryNumber, c.streetPredirection, c.streetName, c.streetSuffix, c.streetPostdirection].filter(Boolean).join(" ");
  const { firstName, lastName } = cleanSigner(sender);
  return fingerprint(secret, "send-claim", [
    office, cleanFormField("$EMAIL", sender.email).trim().toLowerCase(), firstName, lastName,
    cleanFormField("$SUBJECT", subject), cleanFormField("$MESSAGE", body), street, c.zipcode?.slice(0, 5),
  ]);
}

/** A fresh request can retry a definite failure. A waiter shares it with the first caller. */
function savedOutcome(userId: SendRequest["userId"], previous: SendOutcome, row: Submission, waited: boolean, ownSender: boolean): SendOutcome | null {
  const { status } = row;
  // Without an image and its ID, or once our own sender handles the office, nobody can answer it.
  const unsolvable = status === "captcha_needed" && (!row.delivery_url || !row.delivery_uid || ownSender);
  if (unsolvable && !waited) return null;
  let outcome: SendOutcome;
  if (status === "captcha_needed") {
    outcome = { ...previous, status, captchaUrl: row.delivery_url ?? undefined };
  } else if (status === "success" || status === "queued" || status === "queued_an" || status === "held") {
    outcome = { ...previous, status };
    if ((status === "held" || status === "queued") && relayOutage(row.delivery_error)) outcome.outage = true;
  } else if (waited || status === "submitted_unconfirmed") {
    outcome = { ...previous, status: "error", error: row.delivery_error ?? undefined };
  } else {
    return null;
  }

  if (row.user_id === null) outcome.reused = "unowned";
  else if (row.user_id !== userId) outcome.reused = "owned";
  return outcome;
}

/** Read the original outcome and the current claim together, even if either has disappeared. */
async function lookUp(
  db: D1Database, key: string, previous: SendOutcome, deadline: number, now: () => number, sleep: (ms: number) => Promise<void>,
) {
  const id = previous.submissionId;
  let delay = FIRST_POLL_MS;
  // Whether we saw the attempt still running, rather than only failing to read it.
  let waited = false;
  let logged = false;
  let queued: Submission | undefined;
  for (;;) {
    try {
      const row = await db.prepare(
        `SELECT ${heldStatusSql("m.")} AS status, m.delivery_url, m.delivery_uid, m.delivery_error, m.user_id, c.submission_id AS owner
         FROM (SELECT ? AS id, ? AS key) attempt
         LEFT JOIN message_submissions m ON m.id = attempt.id
         LEFT JOIN send_claims c ON c.key = attempt.key`,
      ).bind(id, key).first<Submission>();
      // A failed attempt writes its row and then deletes its claim. Waiters still get that failure.
      // A letter is saved as queued just before the queue takes it. Look again in case the queue refused it.
      if (row?.status === "queued" && !queued) queued = row;
      else if (row?.status) return { row, waited };
      if (row && row.owner !== id) return "restart";
      waited = true;
    } catch (err) {
      // We know someone has the claim. A read error must never authorize another send.
      if (!logged) logSendError("Could not read send claim", previous.bioguideId, err);
      logged = true;
    }
    const remaining = deadline - now();
    if (remaining <= 0) return queued ? { row: queued, waited } : "timeout";
    await sleep(Math.min(delay, remaining));
    delay = Math.min(delay * 2, MAX_POLL_MS);
  }
}

type Decision = { key?: string; previous?: never } | { previous: SendOutcome; key?: never };

/** Claim this office before sending, or reuse the first attempt's receipt. */
export async function claimSend(
  db: D1Database, guard: SendGuard, req: SendRequest, ours: SendOutcome, sentSubject: string, signedBody: string, ownSender: boolean,
): Promise<Decision> {
  const { now = Date.now, sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) } = guard;
  const expires = (time: number) => new Date(time + CLAIM_MS).toISOString();
  let key: string;
  try {
    key = await claimKey(guard.secret, req, ours.bioguideId, sentSubject, signedBody);
  } catch (err) {
    logSendError("Could not fingerprint send", ours.bioguideId, err);
    return {};
  }

  /** Writes our claim if the condition allows it, then reads who holds it. A repeated write finds our own ID. */
  const take = async (write: () => D1PreparedStatement) => {
    let claim: Claim | undefined;
    await saveWithRetry("Could not claim send", ours.bioguideId, async () => {
      const [, read] = await db.batch<Claim>([
        write(), db.prepare("SELECT submission_id, expires_at FROM send_claims WHERE key = ?").bind(key),
      ]);
      claim = read.results[0];
    });
    return claim;
  };

  let previous = ours;
  let waitDeadline: number | undefined;
  let pendingUntil = 0;
  for (let n = 0; n < MAX_CLAIM_TRIES; n++) {
    let claim = await take(() => db.prepare("INSERT OR IGNORE INTO send_claims (key, submission_id, expires_at) VALUES (?, ?, ?)")
      .bind(key, ours.submissionId, expires(now())));
    // A missing table or unavailable D1 shouldn't prevent delivery.
    if (!claim) return {};
    if (Date.parse(claim.expires_at) <= now()) {
      claim = await take(() => db.prepare(`UPDATE send_claims SET submission_id = ?2, expires_at = ?3 WHERE key = ?4 AND ${EXPIRED_CLAIM}`)
        .bind(new Date(now()).toISOString(), ours.submissionId, expires(now()), key));
      if (!claim) continue;
    }
    if (claim.submission_id === ours.submissionId) return { key };

    previous = { ...ours, submissionId: claim.submission_id };
    waitDeadline ??= now() + WAIT_MS;
    pendingUntil = Date.parse(claim.expires_at) - CLAIM_MS + ATTEMPT_MS;
    const found = await lookUp(db, key, previous, Math.min(waitDeadline, pendingUntil), now, sleep);
    if (found === "timeout") break;
    if (found === "restart") continue;
    const outcome = savedOutcome(req.userId, previous, found.row, found.waited, ownSender);
    if (outcome) return { previous: outcome };

    // Two retries can both see the same cancellation or failed queue job. Only one can replace it.
    const taken = await take(() => db.prepare("UPDATE send_claims SET submission_id = ?, expires_at = ? WHERE key = ? AND submission_id = ?")
      .bind(ours.submissionId, expires(now()), key, claim.submission_id));
    // The earlier attempt definitely didn't go, so this one must, claim or no claim.
    if (!taken) return {};
    if (taken.submission_id === ours.submissionId) return { key };
  }
  return { previous: { ...previous, status: "error", error: "submitted_unconfirmed", unsaved: true, pendingUntil } };
}

export async function releaseSend(db: D1Database, key: string, ours: SendOutcome) {
  await saveWithRetry("Could not release send claim", ours.bioguideId, () =>
    db.prepare("DELETE FROM send_claims WHERE key = ? AND submission_id = ?").bind(key, ours.submissionId).run());
}
