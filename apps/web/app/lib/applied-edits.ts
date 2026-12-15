import { fieldTokens } from "./office-fields";

/** Edits the AI suggests are made straight in the Message box. */
export interface Edit {
  original: string;
  replacement: string;
  reason: string;
}

function once(text: string, needle: string): number {
  if (!needle) return -1;
  const at = text.indexOf(needle);
  return at >= 0 && text.indexOf(needle, at + 1) < 0 ? at : -1;
}

/**
 * Makes each edit where its wording appears in the text as written, never inside a phrase an
 * earlier edit put in, and never overlapping another edit. An edit whose wording appears more than
 * once is dropped rather than guessed at, and so is one that doesn't fit.
 */
export function applyEdits(text: string, edits: Edit[]): { text: string; applied: number } {
  const ranges: Array<{ edit: Edit; at: number }> = [];
  for (const e of edits) {
    const at = once(text, e.original);
    if (at < 0) continue;
    const end = at + e.original.length;
    if (ranges.some((r) => at < r.at + r.edit.original.length && r.at < end)) continue;
    ranges.push({ edit: e, at });
  }
  let out = "";
  let last = 0;
  for (const { edit, at } of ranges.sort((a, b) => a.at - b.at)) {
    out += text.slice(last, at) + edit.replacement;
    last = at + edit.original.length;
  }
  out += text.slice(last);
  // Check the finished draft too. An edit can touch only part of a bracketed field.
  if (fieldTokens(out).join() !== fieldTokens(text).join()) return { text, applied: 0 };
  return { text: out, applied: ranges.length };
}
