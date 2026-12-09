/**
 * Edits the AI suggests are made straight in the Message box. Each one remembers a little of the
 * text around it, so it can be undone (or redone) at its own spot even after the person has typed
 * elsewhere, or found again when the same wording appears twice.
 */
export interface Edit {
  original: string;
  replacement: string;
  reason: string;
}

export interface AppliedEdit extends Edit {
  /** A few characters just before and after the edit, as the Message box reads now. */
  before: string;
  after: string;
  undone: boolean;
}

const CONTEXT = 16;
const SHORT = 6;

function once(text: string, needle: string): number {
  if (!needle) return -1;
  const at = text.indexOf(needle);
  return at >= 0 && text.indexOf(needle, at + 1) < 0 ? at : -1;
}

function contextsAt(text: string, at: number, length: number): { before: string; after: string } {
  return { before: text.slice(Math.max(0, at - CONTEXT), at), after: text.slice(at + length, at + length + CONTEXT) };
}

/**
 * Makes each edit at the first place its wording appears in the text as written, never inside a
 * phrase an earlier edit put in, and never overlapping another edit. Edits that don't fit are dropped.
 */
export function applyEdits(text: string, edits: Edit[]): { text: string; applied: AppliedEdit[] } {
  const ranges: Array<{ edit: Edit; at: number }> = [];
  for (const e of edits) {
    if (!e.original) continue;
    let from = 0;
    let at = -1;
    while ((at = text.indexOf(e.original, from)) >= 0) {
      const end = at + e.original.length;
      if (!ranges.some((r) => at < r.at + r.edit.original.length && r.at < end)) break;
      from = at + 1;
    }
    if (at >= 0) ranges.push({ edit: e, at });
  }
  // Build the result from left to right, noting where each edit lands in it.
  const sorted = [...ranges].sort((a, b) => a.at - b.at);
  let out = "";
  let last = 0;
  const landed = new Map<Edit, number>();
  for (const { edit, at } of sorted) {
    out += text.slice(last, at);
    landed.set(edit, out.length);
    out += edit.replacement;
    last = at + edit.original.length;
  }
  out += text.slice(last);
  // Listed in the order the AI gave them.
  const applied = ranges.map(({ edit }) => {
    const at = landed.get(edit)!;
    return { ...edit, ...contextsAt(out, at, edit.replacement.length), undone: false };
  });
  return { text: out, applied };
}

/**
 * Where the edit's current wording sits in the text, or -1 when it can't be told apart.
 * Tries the wording with the text on both sides, then one side, then a shorter piece of one side.
 * Never the bare wording alone: a common word could be anywhere.
 */
export function locate(text: string, e: AppliedEdit): number {
  const current = e.undone ? e.original : e.replacement;
  const shortBefore = e.before.slice(-SHORT);
  const shortAfter = e.after.slice(0, SHORT);
  const tries: Array<[string, number]> = [
    [e.before + current + e.after, e.before.length],
    [e.before + current, e.before.length],
    [current + e.after, 0],
    [shortBefore + current + shortAfter, shortBefore.length],
  ];
  for (const [needle, offset] of tries) {
    // Context alone isn't enough to pin down an edit: the needle must be longer than the wording.
    if (needle.length <= current.length) continue;
    const at = once(text, needle);
    if (at >= 0) return at + offset;
  }
  // An edit at the very start or end of the message has no text on that side.
  if (!e.before && text.startsWith(current + e.after.slice(0, SHORT)) && current) return 0;
  if (!e.after && current && text.endsWith(e.before.slice(-SHORT) + current)) return text.length - current.length;
  return -1;
}

/** The text with one edit undone (or redone) at its own spot, or null if that spot can't be found. */
export function toggleEdit(text: string, e: AppliedEdit): string | null {
  const at = locate(text, e);
  if (at < 0) return null;
  const [from, to] = e.undone ? [e.original, e.replacement] : [e.replacement, e.original];
  return text.slice(0, at) + to + text.slice(at + from.length);
}

/** Notes where every edit sits in this text now, so later undos find them after other changes. */
export function refreshContexts(text: string, edits: AppliedEdit[]): AppliedEdit[] {
  return edits.map((e) => {
    const at = locate(text, e);
    return at < 0 ? e : { ...e, ...contextsAt(text, at, (e.undone ? e.original : e.replacement).length) };
  });
}

/**
 * Undoes or redoes edit i, then refreshes every edit's surrounding text, since a neighbour's
 * context may have just changed. Null if the edit's spot can't be found.
 */
export function toggleAt(text: string, edits: AppliedEdit[], i: number): { text: string; edits: AppliedEdit[] } | null {
  const e = edits[i];
  if (!e) return null;
  // Find the others first, while their recorded contexts still describe the text.
  const at = locate(text, e);
  if (at < 0) return null;
  const spots = edits.map((x, j) => (j === i ? at : locate(text, x)));
  const [from, to] = e.undone ? [e.original, e.replacement] : [e.replacement, e.original];
  const next = text.slice(0, at) + to + text.slice(at + from.length);
  const shift = to.length - from.length;
  const flipped = edits.map((x, j) => (j === i ? { ...x, undone: !x.undone } : x));
  return {
    text: next,
    edits: flipped.map((x, j) => {
      let spot = spots[j];
      if (spot < 0) return x;
      if (j !== i && spot >= at + from.length) spot += shift;
      else if (j !== i && spot > at) return x; // Overlapped the toggled edit: keep what we had.
      return { ...x, ...contextsAt(next, spot, (x.undone ? x.original : x.replacement).length) };
    }),
  };
}
