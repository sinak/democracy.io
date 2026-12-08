// Shared by the server and the campaign editor, which shows the suggestion live.
/**
 * Words-level change ratio between two letters (0 = same, 1 = entirely different),
 * from the longest common subsequence of words.
 */
export function changeRatio(a: string, b: string): number {
  const wa = a.split(/\s+/).filter(Boolean);
  const wb = b.split(/\s+/).filter(Boolean);
  if (!wa.length && !wb.length) return 0;
  // LCS with two rows; letters are capped at 10k characters so this stays small.
  let prev = new Uint16Array(wb.length + 1);
  for (let i = 1; i <= wa.length; i++) {
    const cur = new Uint16Array(wb.length + 1);
    for (let j = 1; j <= wb.length; j++) cur[j] = wa[i - 1] === wb[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  const lcs = prev[wb.length];
  return 1 - (2 * lcs) / (wa.length + wb.length);
}

/** Suggests minor or major from how much changed. The organizer decides. */
export function suggestChangeKind(oldLetter: string, newLetter: string, oldSubject: string, newSubject: string): "minor" | "major" {
  if (changeRatio(oldLetter, newLetter) > 0.15) return "major";
  if (changeRatio(oldSubject, newSubject) > 0.5) return "major";
  return "minor";
}

