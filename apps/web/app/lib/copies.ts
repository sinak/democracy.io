import { withoutGreeting } from "./letter";

export function normalizeLetter(body: string) {
  return withoutGreeting(body).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function hash(text: string, seed: number) {
  let h = seed;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h;
}

// Phrases are 53-bit hashes: strings for a month of letters won't fit in a Worker.
const key = (a: number, b: number) => (a >>> 0) * 2 ** 21 + ((b ^ (b >>> 15)) & 0x1fffff);

function eightWords(words: string[]) {
  const first = words.map(w => hash(w, 0x811c9dc5));
  const second = words.map(w => hash(w, 0x2f0b4c47));
  const result = new Set<number>();
  for (let i = 0; i <= words.length - 8; i++) {
    let [a, b] = [0, 0];
    for (let j = i; j < i + 8; j++) {
      a = Math.imul(a ^ first[j], 16777619);
      b = Math.imul(b ^ second[j], 0x5bd1e995);
    }
    result.add(key(a, b));
  }
  return result;
}

const wholeText = (text: string) => key(hash(text, 0x1b873593), hash(text, 0x3c6ef372));

/** What a letter must share to match. Under 20 words that is its whole text. */
function phrases(text: string) {
  const words = text.split(" ");
  if (words.length < 8) return new Set<number>();
  return words.length < 20 ? new Set([wholeText(text)]) : eightWords(words);
}

/** How many letters use each phrase that at least 5 of them share. */
export function sharedPhrases(texts: Map<string, number>) {
  // The first pass only rules phrases out. Unique ones rarely get past it.
  const buckets = new Uint8Array(1 << (texts.size < 500 ? 17 : 21));
  const bucket = (phrase: number) => phrase % buckets.length;
  const phrasesOf = (text: string) => {
    const words = text.split(" ");
    const result = eightWords(words);
    if (words.length >= 8 && words.length < 20) result.add(wholeText(text));
    return result;
  };
  for (const [text, n] of texts) {
    for (const phrase of phrasesOf(text)) buckets[bucket(phrase)] = Math.min(5, buckets[bucket(phrase)] + n);
  }
  const letters = new Map<number, number>();
  for (const [text, n] of texts) {
    for (const phrase of phrasesOf(text)) if (buckets[bucket(phrase)] >= 5) letters.set(phrase, (letters.get(phrase) ?? 0) + n);
  }
  for (const [phrase, n] of letters) if (n < 5) letters.delete(phrase);
  return letters;
}

export interface Campaign { id: string | null }
type Match = Campaign | "written" | "unknown";

function tally<T>(items: T[]) {
  const counts = new Map<T, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return counts;
}

/** Sort normalized letters. A page's letters always belong to it. Pasted texts
 * first form groups with letters that are mostly the same in both directions, so
 * a letter that combines two campaigns can't merge them. Then what is left can
 * join a campaign that covers at least half of it. Every campaign a pasted
 * letter joins needs 5 letters of its own. */
export function groupLetters(rows: { text: string; campaign_id: string | null }[]): Match[] {
  const shared = sharedPhrases(tally(rows.map(r => r.text)));
  const pages = new Map<string, Campaign>();
  const exact = new Map<string, Campaign>();
  // Most phrases belong to one campaign, so an array for each would waste memory.
  const index = new Map<number, Campaign | Campaign[]>();
  const lengths = new Map<Campaign, number>();
  const sizes = new Map<Campaign, number>();

  // Only one text stands for each campaign, so edits can't bridge two others.
  function register(text: string, group: Campaign) {
    const parts = phrases(text);
    lengths.set(group, parts.size);
    for (const part of parts) {
      if (!shared.has(part)) continue;
      const entry = index.get(part);
      index.set(part, !entry ? group : Array.isArray(entry) ? [...entry, group] : [entry, group]);
    }
  }

  function closest(parts: Set<number>, allowed: (group: Campaign, hits: number) => boolean) {
    const hits = new Map<Campaign, number>();
    for (const part of parts) {
      const entry = index.get(part);
      if (!entry) continue;
      for (const group of Array.isArray(entry) ? entry : [entry]) hits.set(group, (hits.get(group) ?? 0) + 1);
    }
    let best: Campaign | undefined;
    let score = 0;
    for (const [group, n] of hits) {
      if (n > score && n * 2 >= parts.size && allowed(group, n)) {
        best = group;
        score = n;
      }
    }
    return best;
  }

  const versions = new Map<Campaign, Map<string, number>>();
  for (const { campaign_id: id, text } of rows) {
    if (id === null) continue;
    const group = pages.get(id) ?? { id };
    pages.set(id, group);
    sizes.set(group, (sizes.get(group) ?? 0) + 1);
    if (!text) continue;
    // An exact paste of any version belongs to the page it came from.
    if (!exact.has(text)) exact.set(text, group);
    const counts = versions.get(group) ?? new Map<string, number>();
    counts.set(text, (counts.get(text) ?? 0) + 1);
    versions.set(group, counts);
  }
  // Prefer the most frequent version over a personal rewrite.
  for (const [group, counts] of versions) register([...counts].reduce((a, b) => b[1] > a[1] ? b : a)[0], group);

  // Start with the most common text, then the one closest to what others sent.
  const pasted = [...tally(rows.flatMap(r => r.campaign_id === null ? [r.text] : []))].flatMap(([text, letters]) => {
    let common = 0;
    let support = 0;
    const parts = phrases(text);
    for (const part of parts) {
      const n = shared.get(part);
      if (n) { common++; support += n; }
    }
    return common && common * 2 >= parts.size ? [{ text, letters, support: support / parts.size }] : [];
  }).sort((a, b) => b.letters - a.letters || b.support - a.support);
  const matches = new Map<string, Campaign>();
  for (const { text, letters } of pasted) {
    let group = exact.get(text) ?? closest(phrases(text), (g, hits) => hits * 2 >= lengths.get(g)!);
    if (!group) {
      group = { id: null };
      register(text, group);
    }
    matches.set(text, group);
    sizes.set(group, (sizes.get(group) ?? 0) + letters);
  }
  const large = (group: Campaign) => sizes.get(group)! >= 5;
  for (const { text } of pasted) {
    if (large(matches.get(text)!)) continue;
    const group = closest(phrases(text), large);
    if (group) matches.set(text, group);
    else matches.delete(text);
  }
  return rows.map(({ campaign_id, text }) =>
    campaign_id !== null ? pages.get(campaign_id)! : text ? matches.get(text) ?? "written" : "unknown");
}
