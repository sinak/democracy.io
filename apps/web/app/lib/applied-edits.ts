// Makes the writing helper's edits in a message and finds each one again later, so a single
// edit can be undone or redone even after the person has typed elsewhere. Runs in the browser.

export interface Edit {
  original: string;
  replacement: string;
  reason: string;
}

/** An edit as made: the text just before and after it, to find the right spot again. */
export interface AppliedEdit extends Edit {
  before: string;
  after: string;
  undone: boolean;
}

const CONTEXT = 16;

/** Makes each edit whose original is in the text, in order; returns the text and the edits made. */
export function applyEdits(text: string, edits: Edit[]): { text: string; applied: AppliedEdit[] } {
  let out = text;
  const spots: Array<{ edit: Edit; at: number }> = [];
  for (const e of edits) {
    const at = out.indexOf(e.original);
    if (!e.original || at < 0) continue;
    out = out.slice(0, at) + e.replacement + out.slice(at + e.original.length);
    const shift = e.replacement.length - e.original.length;
    for (const s of spots) if (s.at > at) s.at += shift;
    spots.push({ edit: e, at });
  }
  const applied = spots.map(({ edit, at }) => ({
    ...edit,
    before: out.slice(Math.max(0, at - CONTEXT), at),
    after: out.slice(at + edit.replacement.length, at + edit.replacement.length + CONTEXT),
    undone: false,
  }));
  return { text: out, applied };
}

/** Where the edit's current wording sits in the text now, or -1 if it can't be told apart. */
export function locate(text: string, e: AppliedEdit): number {
  const current = e.undone ? e.original : e.replacement;
  const withContext = e.before + current + e.after;
  const first = text.indexOf(withContext);
  if (first >= 0 && text.indexOf(withContext, first + 1) < 0) return first + e.before.length;
  // Context changed (they typed nearby): fall back to the wording alone, if it occurs exactly once.
  if (!current) return -1;
  const only = text.indexOf(current);
  return only >= 0 && text.indexOf(current, only + 1) < 0 ? only : -1;
}

/** Undoes or redoes one edit in the text as it is now; null if its spot can't be found. */
export function toggleEdit(text: string, e: AppliedEdit): string | null {
  const at = locate(text, e);
  if (at < 0) return null;
  const [from, to] = e.undone ? [e.original, e.replacement] : [e.replacement, e.original];
  return text.slice(0, at) + to + text.slice(at + from.length);
}
