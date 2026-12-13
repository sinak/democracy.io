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
              group_concat(coalesce(recipient_name, bioguide_id) || CASE
                WHEN lower(delivery_status) = 'error' AND held THEN ' (waiting for a form fix)'
                ELSE CASE lower(delivery_status)
                WHEN 'error' THEN ' (didn''t go through)'
                WHEN 'queued' THEN ' (sending)'
                WHEN 'captcha_needed' THEN ' (not sent: the office''s "are you a person" check wasn''t finished)'
                ELSE '' END END, ', ') AS recipients,
              max(is_public) AS is_public
       FROM (SELECT m.*, EXISTS (SELECT 1 FROM held_letters h WHERE h.submission_id = m.id) AS held
             FROM message_submissions m WHERE m.user_id = ? ORDER BY m.batch_id, coalesce(m.recipient_name, m.bioguide_id))
       GROUP BY batch_id ORDER BY at DESC LIMIT 50`,
    )
    .bind(userId)
    .all<SentBatch>();
}
