// A rounded endpoint cannot establish that every letter or no letter matched.
export function copyShareText(share: number) {
  if (share === 0) return "few or no";
  if (share === 100) return "nearly all";
  return `about ${share}%`;
}

export function copySentence(share: number, topic?: string) {
  const amount = copyShareText(share);
  const group = topic ? `${topic} letters` : "letters";
  const of = share === 0 || share === 100 ? " " : " of ";
  return amount[0].toUpperCase() + amount.slice(1) + of + group + " used shared text.";
}

export const numberPattern = /\d+(?:,\d{3})*(?:\.\d+)?(?:\s*%|\s+percent\b)?/gi;
export const normalizeNumber = (n: string) => n.replaceAll(",", "").replace(/\s*(%|percent)$/i, "%");
export const numbers = (s: string) => (s.normalize("NFKC").match(numberPattern) ?? []).map(normalizeNumber);

const abbreviations = new Set(["u.s.", "h.r.", "s.", "h.", "res.", "j.", "con.", "sen.", "rep.", "dr.", "sec."]);

export function sentences(text: string) {
  const parts: string[] = [];
  let start = 0;
  for (const end of text.matchAll(/[.!?]\s+/g)) {
    const part = text.slice(start, end.index + 1);
    const last = part.slice(part.lastIndexOf(" ") + 1).toLowerCase();
    if (abbreviations.has(last)) continue;
    parts.push(part);
    start = end.index + end[0].length;
  }
  parts.push(text.slice(start));
  return parts;
}

export const shared = /\b(?:shared (?:text|wording|language)|copies|copied|same (?:text|wording)|template)\b/i;

export function sharedClause(sentence: string) {
  return sentence.split(/[,;]|\b(?:and|but)\b/i).find(part => shared.test(part));
}

/** Whether a sentence already gives this share of letters that used shared text. */
export function discloses(sentence: string, share: number) {
  const clause = sharedClause(sentence);
  if (!clause) return false;
  const [before, after] = clause.split(shared);
  const verb = before.replace(/\b(?:use[ds]?|based on|written from|rely on|include[ds]?|contain(?:ed|s)?)\s+(?:a |the |any )?$/i, "");
  if (/\b(?:not|never|no|didn['’]t|weren['’]t|wasn['’]t)\s*$/i.test(verb)) return false;
  if (/^\s+(?:was|were|is|are) (?:not|never) (?:used|found|present)\b/i.test(after)) return false;
  return numbers(sentence).includes(share + "%") || (share === 100 && /\bnearly all\b/i.test(sentence));
}
