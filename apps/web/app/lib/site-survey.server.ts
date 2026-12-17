// Stores and reads answers to the sent page's old-site/new-site question.
import { browserLabel } from "./feedback.server";
import type { SurveyAnswer, SurveyPreference } from "./site-survey";

/** A visitor can add to their answer (preference, comment) for this long after the first step. */
const EDIT_WINDOW_MINUTES = 60;

/**
 * Saves one step of an answer. Later steps carry the same id and replace the row,
 * but only for an hour, so an id that leaks can't rewrite an old answer.
 * Returns false when that hour has passed.
 */
export async function saveSurveyAnswer(db: D1Database, a: SurveyAnswer, userAgent: string | null, now = Date.now()): Promise<boolean> {
  const ts = new Date(now).toISOString();
  const row = await db
    .prepare(
      `INSERT INTO site_survey (id, created_at, updated_at, used_old, prefers, comment, browser) VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (id) DO UPDATE SET used_old = excluded.used_old, prefers = excluded.prefers, comment = excluded.comment, updated_at = excluded.updated_at
         WHERE site_survey.created_at > ?7
       RETURNING id`,
    )
    .bind(a.id, ts, a.usedOld ? 1 : 0, a.prefers, a.comment, browserLabel(userAgent), new Date(now - EDIT_WINDOW_MINUTES * 60_000).toISOString())
    .first<{ id: string }>();
  return Boolean(row);
}

export interface SurveySummary {
  total: number;
  firstTime: number;
  usedOld: number;
  prefers: Record<SurveyPreference, number>;
  /** Used the old site but didn't say which they prefer. */
  noPreference: number;
  comments: Array<{ id: string; at: string; usedOld: boolean; prefers: SurveyPreference | null; comment: string; browser: string | null }>;
}

export async function surveySummary(db: D1Database, { since, comments = 100 }: { since?: string; comments?: number } = {}): Promise<SurveySummary> {
  const from = since ?? "";
  const [counts, rows] = await Promise.all([
    db
      .prepare("SELECT used_old, prefers, count(*) AS n FROM site_survey WHERE created_at >= ? GROUP BY used_old, prefers")
      .bind(from)
      .all<{ used_old: number; prefers: SurveyPreference | null; n: number }>(),
    db
      .prepare("SELECT id, created_at, used_old, prefers, comment, browser FROM site_survey WHERE created_at >= ? AND comment IS NOT NULL ORDER BY created_at DESC LIMIT ?")
      .bind(from, comments)
      .all<{ id: string; created_at: string; used_old: number; prefers: SurveyPreference | null; comment: string; browser: string | null }>(),
  ]);
  const s: SurveySummary = { total: 0, firstTime: 0, usedOld: 0, prefers: { new: 0, old: 0, same: 0 }, noPreference: 0, comments: [] };
  for (const c of counts.results) {
    s.total += c.n;
    if (!c.used_old) s.firstTime += c.n;
    else {
      s.usedOld += c.n;
      if (c.prefers) s.prefers[c.prefers] += c.n;
      else s.noPreference += c.n;
    }
  }
  s.comments = rows.results.map((r) => ({ id: r.id, at: r.created_at, usedOld: Boolean(r.used_old), prefers: r.prefers, comment: r.comment, browser: r.browser }));
  return s;
}

/** One line for the weekly digest email. Empty when nobody has answered. */
export function surveyDigestLine(s: SurveySummary): string {
  if (s.total === 0) return "";
  const p = s.prefers;
  return `Old site or new (sent-page question, last 7 days): of ${s.usedOld} who used the old site, ${p.new} prefer the new one, ${p.old} the old one, ${p.same} say about the same${
    s.noPreference ? `, ${s.noPreference} didn't say` : ""
  }. ${s.firstTime} were first-time visitors. ${s.comments.length} left a comment: see /admin/feedback`;
}
