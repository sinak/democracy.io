export const SIGN_IN_TTL_MINUTES = 30;

/** A topic's counts are only shown publicly once this many people wrote about it. */
export const MIN_PUBLIC_COUNT = 5;

/** Longest message we accept, whatever the office allows. */
export const MAX_MESSAGE = 10_000;

export const FEEDBACK_KINDS = ["problem", "idea", "other"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const MAX_FEEDBACK = 4000;
