import { heldStatusSql } from "./held-letters.server";
import { ACTION_NETWORK_STATUS, NOT_SENT } from "./message-copy";

export interface SentBatch {
  batch_id: string;
  at: string;
  subject: string;
  /** Offices in a stable order, each marked when it didn't get the message (yet). */
  recipients: string;
  is_public: number;
}

/** The account page's "Messages you've sent": one row per send, newest first. */
export function messageHistory(db: D1Database, userId: string) {
  return db
    .prepare(
      `SELECT batch_id, max(submitted_at) AS at, subject,
              group_concat(coalesce(recipient_name, bioguide_id) || CASE lower(status)
                WHEN 'captcha_required' THEN ' (Not sent. ' || ? || ')'
                WHEN 'bot_wall' THEN ' (not sent because the office blocks automated visits)'
                WHEN 'cwc_refused' THEN ' (not sent because Congress''s message system refused it)'
                WHEN 'over_limit' THEN ' (not sent because the message is too long)'
                WHEN 'subject_over_limit' THEN ' (not sent because the subject is too long)'
                WHEN 'submitted_unconfirmed' THEN ' (the office didn''t confirm it arrived)'
                WHEN 'error' THEN CASE WHEN outage
                                       THEN ' (didn''t go through because the delivery service was down)' ELSE ' (didn''t go through)' END
                WHEN 'held' THEN CASE WHEN outage THEN ' (waiting because the delivery service was down)'
                                      ELSE ' (waiting for a form fix)' END
                WHEN 'cancelled' THEN ' (not sent: you cancelled it)'
                WHEN 'queued' THEN CASE WHEN outage THEN ' (retrying because the delivery service was down)' ELSE ' (sending)' END
                WHEN 'queued_an' THEN ' (' || ? || ')'
                WHEN 'captcha_needed' THEN ' (not sent: the office''s "are you a person" check wasn''t finished)'
                ELSE '' END, ', ') AS recipients,
              max(is_public) AS is_public
       FROM (SELECT m.*, ${heldStatusSql("m.")} AS status,
                    delivery_error GLOB 'Relay returned 5[0-9][0-9]*' OR delivery_error GLOB 'Relay unreachable:*' AS outage
             FROM message_submissions m WHERE m.user_id = ? ORDER BY m.batch_id, coalesce(m.recipient_name, m.bioguide_id))
       GROUP BY batch_id ORDER BY at DESC LIMIT 50`,
    )
    .bind(NOT_SENT.captcha_required.note, ACTION_NETWORK_STATUS, userId)
    .all<SentBatch>();
}
