// The question on the sent page about the old site and the new one. Shared by
// the card (components/site-survey.tsx) and the server (site-survey.server.ts).

export const SURVEY_PREFERENCES = ["new", "old", "same"] as const;
export type SurveyPreference = (typeof SURVEY_PREFERENCES)[number];
export const MAX_SURVEY_COMMENT = 2000;

export interface SurveyAnswer {
  /** Random, made in the browser: every step of one visitor's answer carries the same one. */
  id: string;
  usedOld: boolean;
  /** Only for people who used the old site. */
  prefers: SurveyPreference | null;
  comment: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A posted answer, checked and tidied. Null if it isn't one. */
export function parseSurveyAnswer(raw: unknown): SurveyAnswer | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.id !== "string" || !UUID.test(v.id) || typeof v.usedOld !== "boolean") return null;
  if (v.prefers != null && !SURVEY_PREFERENCES.includes(v.prefers as SurveyPreference)) return null;
  if (v.comment != null && typeof v.comment !== "string") return null;
  const comment = typeof v.comment === "string" ? v.comment.trim() : "";
  if (comment.length > MAX_SURVEY_COMMENT) return null;
  return {
    id: v.id,
    usedOld: v.usedOld,
    // "Which do you prefer?" means nothing to someone who never saw the old site.
    prefers: v.usedOld ? ((v.prefers as SurveyPreference | null | undefined) ?? null) : null,
    comment: comment || null,
  };
}

/** Where the card's "already answered" note is kept in the browser, so it's asked once. */
export const SURVEY_SEEN_KEY = "dio:site-survey";
