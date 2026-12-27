import { cleanFormField } from "@dio/core";
import { withoutGreeting } from "./letter";

export function normalizeLetter(body: string) {
  return cleanFormField("$MESSAGE", withoutGreeting(body)).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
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
  const result: number[] = [];
  for (let i = 0; i <= words.length - 8; i++) {
    let [a, b] = [0, 0];
    for (let j = i; j < i + 8; j++) {
      a = Math.imul(a ^ first[j], 16777619);
      b = Math.imul(b ^ second[j], 0x5bd1e995);
    }
    result.push(key(a, b));
  }
  return result;
}

const wholeText = (text: string) => key(hash(text, 0x1b873593), hash(text, 0x3c6ef372));

/** What a letter must share to match. Under 20 words that is its whole text.
 * Repeats stay in so that they count towards the length of a letter. */
function phrases(text: string) {
  const words = text.split(" ");
  if (words.length < 8) return [];
  return words.length < 20 ? [wholeText(text)] : eightWords(words);
}

/** How many letters use each phrase that at least 5 of them share. */
export function sharedPhrases(texts: Map<string, number>) {
  // The first pass only rules phrases out. With several buckets for each
  // phrase, unique ones rarely get past it.
  let phraseCount = 0;
  for (const text of texts.keys()) phraseCount += text.length / 6;
  const buckets = new Uint8Array(2 ** Math.min(24, Math.max(17, Math.ceil(Math.log2(phraseCount * 3 + 1)))));
  const bucket = (phrase: number) => phrase % buckets.length;
  const phrasesOf = (text: string) => {
    const words = text.split(" ");
    const result = new Set(eightWords(words));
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
 * first form groups with letters that are mostly the same in both directions.
 * The other letter must cover 60% of a pasted text's shared phrases, or all but
 * one changed word, so a letter that combines two campaigns can't merge them.
 * Then what is left can join a campaign that covers at least half of it. Every
 * campaign a pasted letter joins needs 5 letters of its own. */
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
    // Longer letters can match part of a short text too.
    const parts = eightWords(text.split(" "));
    // One sender's own additions to a pasted text shouldn't keep the rest out.
    // Changing one word breaks up to 8 phrases, which can be half a short letter.
    const pasted = parts.filter(part => shared.has(part)).length;
    lengths.set(group, group.id === null ? Math.min(pasted * 1.2, (pasted - 8) * 2) : parts.length);
    for (const part of new Set(parts)) {
      if (!shared.has(part)) continue;
      const entry = index.get(part);
      index.set(part, !entry ? group : Array.isArray(entry) ? [...entry, group] : [entry, group]);
    }
  }

  function closest(parts: number[], allowed: (group: Campaign, hits: number) => boolean) {
    const hits = new Map<Campaign, number>();
    for (const part of parts) {
      const entry = index.get(part);
      if (!entry) continue;
      for (const group of Array.isArray(entry) ? entry : [entry]) hits.set(group, (hits.get(group) ?? 0) + 1);
    }
    let best: Campaign | undefined;
    let score = 0;
    for (const [group, n] of hits) {
      if (n > score && n * 2 >= parts.length && allowed(group, n)) {
        best = group;
        score = n;
      }
    }
    return best;
  }

  // How much of a text is shared, and how close it is to what others sent.
  function overlap(text: string) {
    const parts = phrases(text);
    const counts = parts.map(part => shared.get(part) ?? 0);
    return {
      mostly: parts.length > 0 && counts.filter(n => n).length * 2 >= parts.length,
      support: counts.reduce((a, b) => a + b, 0) / (parts.length || 1),
    };
  }
  const measured = (counts: Map<string, number>) => [...counts].map(([text, letters]) => ({ text, letters, ...overlap(text) }));
  // Letters arrive in random order, so ties need a fixed one.
  const alphabetical = (a: { text: string }, b: { text: string }) => a.text < b.text ? -1 : 1;

  const versions = new Map<string, string[]>();
  for (const { campaign_id: id, text } of rows) {
    if (id === null) continue;
    if (!versions.has(id)) versions.set(id, []);
    versions.get(id)!.push(text);
  }
  const exactLetters = new Map<string, number>();
  for (const [id, texts] of [...versions].sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1))) {
    const group = { id };
    pages.set(id, group);
    const found = measured(tally(texts.filter(Boolean)))
      .sort((a, b) => b.letters - a.letters || b.support - a.support || alphabetical(a, b));
    sizes.set(group, 0);
    if (!found.length) continue;
    register(found[0].text, group);
    const typical = new Set([...phrases(found[0].text), ...eightWords(found[0].text.split(" "))]);
    for (const { text, letters } of found) {
      // Rewrites count for the page but say nothing about its shared text.
      const parts = phrases(text);
      const similar = text === found[0].text || (parts.length > 0 && parts.filter(p => typical.has(p)).length * 2 >= parts.length);
      if (similar) sizes.set(group, sizes.get(group)! + letters);
      // An exact paste belongs to the page that sent it most, unless it was
      // only a few senders' replacement for the page's letter.
      if ((similar || letters >= 5) && letters > (exactLetters.get(text) ?? 0)) {
        exact.set(text, group);
        exactLetters.set(text, letters);
      }
    }
  }

  // Start with the text closest to the others: personal additions lower it.
  const pasted = measured(tally(rows.flatMap(r => r.campaign_id === null ? [r.text] : []))).filter(t => t.mostly)
    .sort((a, b) => b.support - a.support || b.letters - a.letters || alphabetical(a, b));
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
