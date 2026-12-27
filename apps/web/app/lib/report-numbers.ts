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
