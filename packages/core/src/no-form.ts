// Offices we can't deliver to because the office has no working web contact
// form: it took the form down (often when the member is leaving office), or
// replaced it with one Phantom can't fill yet. The list is kept by hand (and
// by the AI fixer, see docs/ai-fixer.md) in no-form-offices.json, sorted by
// bioguide id. The send flow shows these offices unticked with a label, their
// phone number and website (or, for `unavailable`, their own form), and never
// tries to send to them, including queued retries.
import list from './no-form-offices.json';

export const NO_FORM_REASONS = ['retiring', 'leaving', 'no_form', 'unavailable'] as const;
export type NoFormReason = (typeof NO_FORM_REASONS)[number];

export interface NoFormOffice {
  bioguide: string;
  /** For people reading the file; the site uses the live legislator data. */
  name: string;
  reason: NoFormReason;
  /** When the entry was added (YYYY-MM-DD). */
  since: string;
  /** For `unavailable`: the office's own form, when it isn't the one in the legislator data. */
  form_url?: string;
}

export const NO_FORM_OFFICES = list as NoFormOffice[];
const byId = new Map(NO_FORM_OFFICES.map((o) => [o.bioguide, o]));

export function noFormOffice(bioguideId: string): NoFormOffice | undefined {
  return byId.get(bioguideId.toUpperCase());
}

/** Short label for recipient lists, e.g. "No form – retiring". */
export function noFormLabel(reason: NoFormReason): string {
  switch (reason) {
    case 'retiring':
      return 'No form – retiring';
    case 'leaving':
      return 'No form – leaving office';
    case 'no_form':
      return 'No contact form';
    case 'unavailable':
      return "Can't send from here";
  }
}

/**
 * One sentence on why, naming the office by a short title such as "Sen. Durbin".
 * `termEnd` (YYYY-MM-DD) gives the date for retiring members.
 */
export function noFormReasonText(reason: NoFormReason, who: string, termEnd?: string): string {
  switch (reason) {
    case 'retiring': {
      const end = longDate(termEnd);
      return `${who} is retiring${end ? ` when the term ends on ${end}` : ''}, and the office has taken down its web contact form.`;
    }
    case 'leaving':
      // No date: the data's term end is the seat's, not the day this person leaves.
      return `${who} is leaving office, and the office has taken down its web contact form.`;
    case 'no_form':
      return `${who}'s office doesn't have a web contact form right now.`;
    case 'unavailable':
      return `${who}'s office uses a web contact form that Democracy.io can't fill in yet.`;
  }
}

function longDate(ymd?: string): string | null {
  const d = ymd ? new Date(`${ymd}T12:00:00Z`) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : null;
}
