import { withoutGreeting } from "./letter";

export function normalizeLetter(body: string) {
  return withoutGreeting(body).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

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
  if (!count && words.length >= 8 && words.length < 20) result.add("short:" + text);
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

interface Submission { body: string; campaign_id: string | null }
export interface Campaign { id: string | null }
type Match = Campaign | "written" | "unknown";

function phrases(text: string) {
  const words = text.split(" ");
  if (words.length < 8) return [];
  if (words.length < 20) return ["short:" + text];
  const result: string[] = [];
  for (let i = 0; i <= words.length - 8; i++) result.push(words.slice(i, i + 8).join(" "));
  return result;
}

/** Seed campaign pages first, then match pasted texts from the most common down,
 * so an edited copy never stands in for its campaign. Only a new group's
 * representative enters the index, so an edit can't bridge two unrelated letters.
 * A pasted text needs 5 letters in its own group to count as a campaign. */
export function groupLetters(rows: Submission[]): Match[] {
  const texts = rows.map(r => normalizeLetter(r.body));
  const frequency = shingleFrequencies(texts);
  const pages = new Map<string, Campaign>();
  const exact = new Map<string, Campaign>();
  const index = new Map<string, Campaign[]>();
  const representatives = new Map<Campaign, string>();

  function register(text: string, group: Campaign) {
    for (const phrase of new Set(phrases(text))) {
      const entries = index.get(phrase) ?? [];
      entries.push(group);
      index.set(phrase, entries);
    }
  }

  // Prefer the most frequent version over a personal rewrite. An exact
  // paste of any version still belongs to the page it came from.
  const versions = new Map<Campaign, Map<string, number>>();
  rows.forEach(({ campaign_id: id }, i) => {
    if (id === null) return;
    const group = pages.get(id) ?? { id };
    pages.set(id, group);
    const text = texts[i];
    if (!text) return;
    if (!exact.has(text)) exact.set(text, group);
    const counts = versions.get(group) ?? new Map<string, number>();
    versions.set(group, counts);
    const n = (counts.get(text) ?? 0) + 1;
    counts.set(text, n);
    if (n > (counts.get(representatives.get(group) ?? "") ?? 0)) representatives.set(group, text);
  });
  for (const [group, text] of representatives) register(text, group);

  function match(text: string): Campaign | "written" {
    const parts = phrases(text);
    let shared = 0;
    for (const part of parts) if ((frequency.get(part) ?? 0) >= 5) shared++;
    if (!parts.length || shared * 2 < parts.length) return "written";
    const same = exact.get(text);
    if (same) return same;

    const hits = new Map<Campaign, number>();
    for (const part of parts) {
      for (const group of index.get(part) ?? []) hits.set(group, (hits.get(group) ?? 0) + 1);
    }
    let best: Campaign | undefined;
    let score = 0;
    for (const [group, n] of hits) {
      if (n * 2 >= parts.length && n > score) {
        best = group;
        score = n;
      }
    }
    if (!best) {
      best = { id: null };
      register(text, best);
    }
    return best;
  }

  const pasted = new Map<string, number>();
  rows.forEach(({ campaign_id }, i) => {
    if (campaign_id === null) pasted.set(texts[i], (pasted.get(texts[i]) ?? 0) + 1);
  });
  const matches = new Map<string, Campaign | "written">();
  const sizes = new Map<Campaign, number>();
  // Sorting is stable, so ties keep the batch order.
  for (const [text, n] of [...pasted].sort((a,b) => b[1] - a[1])) {
    const group = match(text);
    matches.set(text, group);
    if (group !== "written") sizes.set(group, (sizes.get(group) ?? 0) + n);
  }
  return rows.map(({ campaign_id, body }, i) => {
    if (campaign_id !== null) return pages.get(campaign_id)!;
    if (!body.trim()) return "unknown";
    const group = matches.get(texts[i])!;
    return group !== "written" && group.id === null && sizes.get(group)! < 5 ? "written" : group;
  });
}
