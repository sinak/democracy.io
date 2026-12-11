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
              group_concat(coalesce(recipient_name, bioguide_id) || CASE lower(delivery_status)
                WHEN 'error' THEN ' (didn''t go through)'
                WHEN 'queued' THEN ' (sending)'
                WHEN 'captcha_needed' THEN ' (not sent: the office''s "are you a person" check wasn''t finished)'
                ELSE '' END, ', ') AS recipients,
              max(is_public) AS is_public
       FROM (SELECT * FROM message_submissions WHERE user_id = ? ORDER BY batch_id, coalesce(recipient_name, bioguide_id))
       GROUP BY batch_id ORDER BY at DESC LIMIT 50`,
    )
    .bind(userId)
    .all<SentBatch>();
}
