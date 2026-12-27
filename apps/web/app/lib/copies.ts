import { withoutGreeting } from "./letter";

export function normalizeLetter(body: string) {
  return withoutGreeting(body).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export type Copy = "copy" | "own" | "unknown";

// A frequency prefilter keeps a month's worth of unique eight-word strings
// out of memory. Collisions only add work: the final comparison is exact.
function shingles(text: string, buckets: Uint8Array, count: boolean) {
  const words = text.split(" ");
  const hashes = words.map(word => {
    let h = 0x811c9dc5;
    for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 16777619);
    return h;
  });
  const result = new Set<string>();
  if (!count && text && words.length < 20) result.add("short:" + text);
  for (let i = 0; i <= words.length - 8; i++) {
    let h = 0;
    for (let j = i; j < i + 8; j++) h = Math.imul(h ^ hashes[j], 16777619);
    const k = h & (buckets.length - 1);
    if (count) {
      if (buckets[k] < 5) buckets[k]++;
    } else if (buckets[k] >= 5) {
      result.add(words.slice(i, i + 8).join(" "));
    }
  }
  return result;
}

/** Keep exact strings only for normalized phrases that may be shared. */
export function shingleFrequencies(texts: string[]) {
  const buckets = new Uint8Array(1 << (texts.length < 500 ? 17 : 21));
  const frequencies = new Map<string, number>();
  for (const text of texts) shingles(text, buckets, true);
  for (const text of texts) {
    for (const s of shingles(text, buckets, false)) frequencies.set(s, (frequencies.get(s) ?? 0) + 1);
  }
  return frequencies;
}

/** One result per letter. Repeating a phrase within a letter counts only once
 * toward the five-letter threshold. Short texts have a separate exact index. */
export function classifyCopies(bodies: string[]): Copy[] {
  const texts = bodies.map(normalizeLetter);
  const frequencies = shingleFrequencies(texts);
  return texts.map((text) => {
    if (!text) return "unknown";
    const words = text.split(" ");
    if (words.length < 20) return (frequencies.get("short:" + text) ?? 0) >= 5 ? "copy" : "own";
    let shared = 0;
    for (let i = 0; i <= words.length - 8; i++) {
      if ((frequencies.get(words.slice(i, i + 8).join(" ")) ?? 0) >= 5) shared++;
    }
    return shared * 2 >= words.length - 7 ? "copy" : "own";
  });
}
