import { fingerprint } from "./crypto.server";
import { heldStatusSql } from "./held-letters.server";
import { logSendError, type SendOutcome, type SendRequest } from "./send.server";

const CLAIM_MS = 3600_000;
const WAIT_MS = 95_000;
const ATTEMPT_MS = 220_000;
const FIRST_POLL_MS = 500;
const MAX_POLL_MS = 2_000;
const MAX_CLAIM_TRIES = 4;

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
  delivery_error: string | null;
  user_id: string | null;
}

function claimKey(secret: string, { sender, address }: SendRequest, office: string, subject: string, body: string) {
  // Require the same street even for a public campaign template. The unit may be omitted on a retry.
  const c = address.components;
  const street = [c.primaryNumber, c.streetPredirection, c.streetName, c.streetSuffix, c.streetPostdirection].filter(Boolean).join(" ");
  return fingerprint(secret, "send-claim", [
    office, sender.email.trim().toLowerCase(), sender.firstName.trim(), sender.lastName.trim(),
    subject, body, street, c.zipcode?.slice(0, 5),
  ]);
}

/** A fresh request can retry a definite failure. A waiter shares it with the first caller. */
async function savedOutcome(
  db: D1Database, userId: SendRequest["userId"], previous: SendOutcome, row: Submission, waited: boolean,
): Promise<SendOutcome | null> {
  const { status } = row;
  let outcome: SendOutcome;
  if (status === "captcha_needed") {
    outcome = { ...previous, status, captchaUrl: row.delivery_url ?? undefined };
  } else if (status === "success" || status === "queued" || status === "queued_an" || status === "held") {
    outcome = { ...previous, status };
  } else if (waited || status === "submitted_unconfirmed") {
    outcome = { ...previous, status: "error", error: row.delivery_error ?? undefined };
  } else {
    return null;
  }

  if (userId && row.user_id === null) {
    try {
      await db.prepare("UPDATE message_submissions SET user_id = ? WHERE id = ? AND user_id IS NULL")
        .bind(userId, previous.submissionId).run();
    } catch (err) {
      logSendError("Could not save previous send to account", previous.bioguideId, err);
    }
  }
  return outcome;
}

/** Read the original outcome and the current claim together, even if either has disappeared. */
async function lookUp(
  db: D1Database, key: string, previous: SendOutcome, deadline: number, now: () => number, sleep: (ms: number) => Promise<void>,
) {
  const id = previous.submissionId;
  let delay = FIRST_POLL_MS;
  let waited = false;
  for (;;) {
    try {
      const row = await db.prepare(
        `SELECT ${heldStatusSql("m.")} AS status, m.delivery_url, m.delivery_error, m.user_id, c.submission_id AS owner
         FROM (SELECT ? AS id, ? AS key) attempt
         LEFT JOIN message_submissions m ON m.id = attempt.id
         LEFT JOIN send_claims c ON c.key = attempt.key`,
      ).bind(id, key).first<Submission>();
      // A failed attempt writes its row and then deletes its claim. Waiters still get that failure.
      if (row?.status) return { row, waited };
      if (row && row.owner !== id) return "restart";
    } catch (err) {
      // We know someone has the claim. A read error must never authorize another send.
      if (!waited) logSendError("Could not read send claim", previous.bioguideId, err);
    }
    const remaining = deadline - now();
    if (remaining <= 0) return "timeout";
    await sleep(Math.min(delay, remaining));
    waited = true;
    delay = Math.min(delay * 2, MAX_POLL_MS);
  }
}

type Decision = { key?: string; previous?: never } | { previous: SendOutcome; key?: never };

/** Claim this office before sending, or reuse the first attempt's receipt. */
export async function claimSend(
  db: D1Database, guard: SendGuard, req: SendRequest, ours: SendOutcome, sentSubject: string, signedBody: string,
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

  let previous = ours;
  let waitDeadline: number | undefined;
  for (let n = 0; n < MAX_CLAIM_TRIES; n++) {
    let claim: Claim;
    try {
      const time = now();
      const [, read] = await db.batch<Claim>([
        db.prepare(`INSERT INTO send_claims (key, submission_id, expires_at) VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET submission_id = excluded.submission_id, expires_at = excluded.expires_at
                    WHERE send_claims.expires_at <= ?`).bind(key, ours.submissionId, expires(time), new Date(time).toISOString()),
        db.prepare("SELECT submission_id, expires_at FROM send_claims WHERE key = ?").bind(key),
      ]);
      claim = read.results[0];
      if (claim.submission_id === ours.submissionId) return { key };
    } catch (err) {
      // A missing table or unavailable D1 shouldn't prevent delivery.
      logSendError("Could not claim send", ours.bioguideId, err);
      return {};
    }

    previous = { ...ours, submissionId: claim.submission_id };
    waitDeadline ??= now() + WAIT_MS;
    const deadline = Math.min(waitDeadline, Date.parse(claim.expires_at) - CLAIM_MS + ATTEMPT_MS);
    const found = await lookUp(db, key, previous, deadline, now, sleep);
    if (found === "timeout") break;
    if (found === "restart") continue;
    const outcome = await savedOutcome(db, req.userId, previous, found.row, found.waited);
    if (outcome) return { previous: outcome };

    // Two retries can both see the same cancellation or failed queue job. Only one can replace it.
    try {
      const update = await db.prepare("UPDATE send_claims SET submission_id = ?, expires_at = ? WHERE key = ? AND submission_id = ?")
        .bind(ours.submissionId, expires(now()), key, claim.submission_id).run();
      if (update.meta.changes === 1) return { key };
    } catch (err) {
      logSendError("Could not take over send claim", ours.bioguideId, err);
      break;
    }
  }
  return { previous: { ...previous, status: "error", error: "submitted_unconfirmed", unsaved: true } };
}

export async function releaseSend(db: D1Database, key: string, ours: SendOutcome) {
  try {
    await db.prepare("DELETE FROM send_claims WHERE key = ? AND submission_id = ?").bind(key, ours.submissionId).run();
  } catch (err) {
    logSendError("Could not release send claim", ours.bioguideId, err);
  }
}
