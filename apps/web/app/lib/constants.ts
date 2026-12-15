export const SIGN_IN_TTL_MINUTES = 30;

/** A topic's counts are only shown publicly once this many people wrote about it. */
export const MIN_PUBLIC_COUNT = 5;

/** Longest message we accept, whatever the office allows. */
export const MAX_MESSAGE = 10_000;
export const MAX_SUBJECT = 200;

export const FEEDBACK_KINDS = ["problem", "idea", "other"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const MAX_FEEDBACK = 4000;

/** One street address suggestion for the address forms (see address-suggest.server.ts). */
export interface AddressSuggestion {
  street: string;
  city: string;
  state: string;
  zip: string;
  /** The whole address on one line, as shown in the list. */
  label: string;
}

/** The ZIP field's pattern: 5 digits, optional +4 (with or without the dash; iOS's number pad has no dash), stray spaces allowed. */
export const ZIP_PATTERN = "\\s*[0-9]{5}(-?[0-9]{4})?\\s*";

/** "12345", "12345-6789" or "123456789", with stray spaces, to "12345" or "12345-6789"; null if it isn't a ZIP. */
export function normalizeZip(raw: string): string | null {
  const m = /^(\d{5})(?:-?(\d{4}))?$/.exec(raw.trim());
  return m ? (m[2] ? `${m[1]}-${m[2]}` : m[1]) : null;
}

/** Props for a profile-handle input. The server lowercases, so capitals (phones capitalize the first letter) are fine here. */
export const HANDLE_INPUT = {
  pattern: "[A-Za-z0-9\\-]{3,30}",
  maxLength: 30,
  autoCapitalize: "none",
  spellCheck: false,
  title: "3 to 30 letters, numbers or dashes",
} as const;

/**
 * Organizer updates (supporters opting in to campaign emails) aren't built yet: there's no way
 * for an organizer to send them, or for a supporter to unsubscribe. Until there is, the opt-in
 * boxes stay hidden and nobody is added to campaign_followers. docs/revamp-scope.md, phase 2.
 */
export const ORGANIZER_UPDATES = false;

/** Days we keep a letter an office's broken form rejected, trying to send it again (lib/held-letters.server.ts). */
export const HOLD_DAYS = 14;

/** Longest first or last name we take: it signs the letter, and office forms take short names. */
export const MAX_NAME = 60;
