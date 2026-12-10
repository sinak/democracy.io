// "Find your words": a Socratic helper. It asks grounding questions, then proposes
// small edits to the person's own text, each of which they accept or reject. For a
// short note it can also offer a fuller version that adds background but nothing
// about the person. Nothing here is stored or logged.
import { arr, chatJson, nullable, obj, str, type LlmConfig } from "./openrouter.server";

const QUESTIONS_SCHEMA = { name: "questions", schema: obj({ questions: arr(str), topicId: nullable(str) }) };
const EDITS_SCHEMA = { name: "edits", schema: obj({ edits: arr(obj({ original: str, replacement: str, reason: str })) }) };
const FULLER_SCHEMA = { name: "fuller", schema: obj({ message: str }) };

export const DEFAULT_QUESTIONS = [
  "How does this affect you, your family or your work here?",
  "What exactly do you want them to do?",
  "What would you accept as a reasonable compromise?",
];

export interface Edit {
  original: string;
  replacement: string;
  reason: string;
}

export interface NewsContext {
  id: string;
  topic: string;
  summary: string;
}

/**
 * Asks 2 or 3 grounding questions. When recent-news briefs are given, also picks
 * the one (if any) that matches the notes, and may ask one question about it,
 * such as what the person wants their legislator to do about a named bill.
 */
export async function groundingQuestions(
  llm: LlmConfig,
  input: { vent: string; recipients: string[]; news?: NewsContext[]; topicId?: string | null },
  fetchImpl?: typeof fetch,
): Promise<{ questions: string[]; topicId: string | null }> {
  const fallback = { questions: DEFAULT_QUESTIONS, topicId: input.topicId ?? null };
  if (!input.vent.trim()) return fallback;
  const news = (input.news ?? []).slice(0, 40);
  try {
    const out = await chatJson<{ questions?: unknown; topicId?: unknown }>(
      llm,
      [
        "You help a constituent find their own words before writing to their members of Congress.",
        "Read their rough notes and ask 2 or 3 short, neutral questions that draw out specifics only they know:",
        "a local or personal effect, the concrete action they want, and what compromise they could accept.",
        "Never suggest opinions, arguments or wording. Never take a political side. Plain language, under 20 words each.",
        news.length
          ? "news lists short briefs on what is happening in Congress now. Set topicId to the id of the one brief the notes are clearly about, or null if none is." +
            (input.topicId ? " topicHint is the topic they chose; prefer it if it fits." : "") +
            " If one matches and names a specific bill, vote or action, one question may ask what they want their legislator to do about it, naming it neutrally. Use only facts from that brief."
          : "",
        'Return JSON {"questions":[string],"topicId":string|null}.',
      ].join(" "),
      { notes: input.vent.slice(0, 4000), writingTo: input.recipients, ...(news.length ? { news, topicHint: input.topicId ?? undefined } : {}) },
      { maxTokens: 400, temperature: 0.3, fetchImpl, schema: QUESTIONS_SCHEMA },
    );
    const qs = Array.isArray(out.questions) ? out.questions.map(String).filter((q) => q.length > 5 && q.length < 200).slice(0, 3) : [];
    const picked = typeof out.topicId === "string" && news.some((n) => n.id === out.topicId) ? out.topicId : (input.topicId ?? null);
    return { questions: qs.length >= 2 ? qs : DEFAULT_QUESTIONS, topicId: picked };
  } catch {
    return fallback;
  }
}

/** Combines notes and answers into a first draft made only of the person's own sentences. */
export function assembleOwnWords(vent: string, answers: Array<{ question: string; answer: string }>): string {
  const parts = [vent.trim(), ...answers.map((a) => a.answer.trim())].filter(Boolean);
  return parts
    .map((p) => {
      const t = p.replace(/\s+/g, " ").trim();
      const capped = t.charAt(0).toUpperCase() + t.slice(1);
      return /[.!?]$/.test(capped) ? capped : `${capped}.`;
    })
    .join("\n\n");
}

/** Keeps only edits whose original text really occurs in the draft, at most once each. */
export function validEdits(draft: string, edits: unknown): Edit[] {
  if (!Array.isArray(edits)) return [];
  const out: Edit[] = [];
  for (const e of edits) {
    const o = e as Partial<Edit>;
    if (typeof o.original !== "string" || typeof o.replacement !== "string" || !o.original.trim()) continue;
    if (!draft.includes(o.original) || o.original === o.replacement) continue;
    // Guard against rewriting: an edit may not replace a long passage with something unrelated.
    if (o.original.length > 400 || o.replacement.length > o.original.length * 2 + 80) continue;
    if (out.some((x) => x.original === o.original)) continue;
    out.push({ original: o.original, replacement: o.replacement, reason: String(o.reason ?? "").slice(0, 200) });
  }
  return out.slice(0, 8);
}

export async function tightenSuggestions(
  llm: LlmConfig,
  input: { draft: string; recipients: string[]; maxLength: number; news?: NewsContext | null },
  fetchImpl?: typeof fetch,
): Promise<Edit[]> {
  const out = await chatJson<{ edits?: unknown }>(
    llm,
    [
      "You are an editor helping a constituent tighten a message to their members of Congress.",
      "The message must stay in their voice: keep their personal details, stories and opinions exactly.",
      "Suggest at most 6 small edits that make it clearer, shorter, more specific or more persuasive:",
      "cut repetition, replace vague phrases, move the specific request up front, soften insults into firm criticism.",
      "Never add facts, statistics, claims or opinions they didn't write. Never take a political side.",
      `The message must fit in ${input.maxLength} characters.`,
      "Each edit's original must be copied exactly from the message (a phrase or sentence, not the whole thing).",
      input.news
        ? "news is a sourced brief on what is happening now. Use it only to correct a bill name or number, a date or a fact the writer got wrong, or to name the bill they clearly mean. Never add arguments from it."
        : "",
      'Return JSON {"edits":[{"original":string,"replacement":string,"reason":string}]}. reason: under 12 words.',
    ].join(" "),
    { message: input.draft.slice(0, 10_000), writingTo: input.recipients, ...(input.news ? { news: input.news.summary } : {}) },
    { maxTokens: 900, temperature: 0.2, fetchImpl, schema: EDITS_SCHEMA },
  );
  return validEdits(input.draft, out.edits);
}

/**
 * Under this many words, Writing help writes a full message from the note rather than only tidying
 * it (Sina, 2026-12-10: "just write a good message with whatever information we have").
 */
export const THIN_WORDS = 160;

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function isThin(draft: string): boolean {
  return wordCount(draft) < THIN_WORDS;
}

const NUMBER_WORDS: Record<string, string> = {
  two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12",
  thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16", seventeen: "17", eighteen: "18", nineteen: "19", twenty: "20",
  thirty: "30", forty: "40", fifty: "50", sixty: "60", seventy: "70", eighty: "80", ninety: "90", hundred: "100",
};
/**
 * Numbers in a text, as digits ("three" and "3" are the same number), with a % or $ kept
 * on so "2 parks" doesn't vouch for "2%". "One" counts only as a digit: "one of", "no one".
 */
function numbersIn(text: string): string[] {
  const digits = [...text.matchAll(/(\$?)(\d+(?:,\d{3})*(?:\.\d+)?)(\s*%|\s*percent\b)?/gi)].map(
    (m) => `${m[1]}${m[2].replace(/,/g, "")}${m[3] ? "%" : ""}`,
  );
  const words = (text.toLowerCase().match(/\b[a-z]+\b/g) ?? []).filter((w) => w in NUMBER_WORDS).map((w) => NUMBER_WORDS[w]);
  const ones = /\bone\b/i.test(text) ? ["1"] : [];
  return [...digits, ...words, ...ones];
}

// Words that make a statistic without a digit: allowed only if the note or brief uses them.
const QUANTITY_WORDS = /\b(percent|percentage|million|millions|billion|billions|trillion|thousand|thousands|hundreds|dozen|dozens|half|majority|most americans)\b/gi;
// Personal details we must never add, like "As a nurse", "I'm a retired teacher" or "my son".
const IDENTITY =
  "parent|mother|father|mom|dad|grandparent|grandmother|grandfather|teacher|educator|nurse|doctor|physician|veteran|student|farmer|rancher|retiree|senior|worker|employee|owner|homeowner|renter|tenant|caregiver|immigrant|patient|survivor|scientist|engineer|lawyer|pastor|firefighter|officer|mechanic|driver|taxpayer|voter|union member|member";
const SELF_CLAIM = new RegExp(`\\b(?:as an?|i am an?|i'm an?|i’m an?|i work as an?)\\s+(?:[a-z-]+\\s+){0,3}?(${IDENTITY})\\b(?:\\s+and\\s+(?:an?\\s+)?(?:[a-z-]+\\s+)?(${IDENTITY})\\b)?`, "gi");
const FAMILY = /\bmy\s+(son|sons|daughter|daughters|kid|kids|child|children|husband|wife|partner|mother|father|mom|dad|parents|grandchildren|grandkids|family|job|business|employer|patients|students|school|doctor|home|house|rent|mortgage|town|neighborhood)\b/gi;
const matchWords = (re: RegExp, text: string) => [...text.matchAll(re)].flatMap((m) => m.slice(1).filter(Boolean)).map((w) => w.toLowerCase());
const hasWord = (w: string, text: string) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(text);
// A note that says nothing in the first person ("Pay teachers more") vouches for no "As a teacher".
const FIRST_PERSON = /\b(i|i'm|i’m|i've|i’ve|my|me|we|our|us)\b/i;

/**
 * Checks a fuller version before we offer it. Returns why it was rejected, or null if it's
 * fine. It must be longer than the note and fit the limit; have no greeting, sign-off or
 * [placeholder]; and use no number, amount, quantity word, "as a …" identity or "my son"
 * detail that isn't in the note (or, for numbers, the news brief). A cheap guard against
 * made-up statistics and personal facts, on top of the prompt.
 */
export function fullerProblem(draft: string, text: string, maxLength: number, sources: string[] = []): string | null {
  if (!text) return "empty";
  if (text.length > maxLength) return "too long";
  if (wordCount(text) < wordCount(draft) + 15) return "too short";
  // The site adds the greeting and signature; a model that adds its own would double them.
  if (/^(?:dear|to the honorable|(?:senator|representative|congress(?:man|woman|member)|rep\.|sen\.)\s+\S+,)/i.test(text)) return "greeting";
  if (/\n\s*(?:sincerely|respectfully|(?:best|warm|kind)\s+regards|yours\s+truly|thank you,)\s*[,.]?\s*(\n|$)/i.test(text)) return "sign-off";
  if (/\[[^\]]{1,40}\]/.test(text)) return "placeholder";
  const known = [draft, ...sources].join("\n");
  const knownNumbers = new Set(numbersIn(known));
  const newNumber = numbersIn(text).find((n) => !knownNumbers.has(n));
  if (newNumber) return `number ${newNumber}`;
  const newQuantity = matchWords(QUANTITY_WORDS, text).find((w) => !hasWord(w, known));
  if (newQuantity) return `quantity "${newQuantity}"`;
  const firstPerson = FIRST_PERSON.test(draft);
  const claim = [...matchWords(SELF_CLAIM, text), ...matchWords(FAMILY, text)].find((w) => !firstPerson || !hasWord(w, draft));
  if (claim) return `personal detail "${claim}"`;
  return null;
}

export function cleanFuller(fuller: string): string {
  return fuller
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The fuller version, cleaned up, or null if it fails the checks in fullerProblem. */
export function validFuller(draft: string, fuller: unknown, maxLength: number, sources: string[] = []): string | null {
  if (typeof fuller !== "string") return null;
  const text = cleanFuller(fuller);
  return fullerProblem(draft, text, maxLength, sources) ? null : text;
}

/** Shortest limit (characters) worth writing a fuller version for. */
const MIN_FULLER_LIMIT = 600;
const fullerMaxWords = (limit: number) => Math.min(230, Math.floor(limit / 7));

/** A fuller version is offered for a short note, when the office's limit leaves room for one. */
export function canOfferFuller(draft: string, maxLength: number): boolean {
  const limit = Math.min(maxLength, 2000);
  return isThin(draft) && limit >= MIN_FULLER_LIMIT && fullerMaxWords(limit) >= wordCount(draft) + 25;
}

/**
 * For a short note, a fuller version of the same message: the person's own points and
 * opinions, plus where they live, who they're writing to, general background, a clear
 * request and (when a news brief matches) the sourced facts. It adds nothing about the
 * person. Offered as a whole, to use or ignore; null when the answer fails the checks
 * or the office's length limit leaves no room for it.
 */
export async function fullerDraft(
  llm: LlmConfig,
  input: {
    draft: string;
    /** The questions we asked and their answers, so a bare "Yes" keeps its meaning. */
    answers?: Array<{ question: string; answer: string }>;
    recipients: string[];
    place?: string | null;
    maxLength: number;
    news?: NewsContext | null;
    /** For testing prompts: told why an answer was rejected. */
    onReject?: (reason: string, text: string) => void;
  },
  fetchImpl?: typeof fetch,
): Promise<string | null> {
  const limit = Math.min(input.maxLength, 2000);
  if (!canOfferFuller(input.draft, input.maxLength)) return null;
  const maxWords = fullerMaxWords(limit);
  const answers = (input.answers ?? []).filter((a) => a.answer.trim()).slice(0, 5);
  const minWords = Math.min(150, maxWords - 30);
  const system = [
    "A constituent wrote a short note to their members of Congress and asked for help turning it into a complete, substantial letter.",
    "Write that letter in the first person, in their voice: plain, warm and direct, like a thoughtful neighbor, never stiff or flowery.",
    `Write 4 paragraphs, ${minWords} to ${maxWords} words in all. Count them: a letter under ${minWords} words is too short. Every sentence must add something new: never restate a point in other words.`,
    "Paragraph 1 (2 sentences): they live in place (if given) and write as a constituent about the subject.",
    "Paragraph 2 (3 or 4 sentences): their concern, keeping every point, detail and opinion they gave and their exact position (smooth the grammar), then why an issue like this matters to people and communities in general terms anyone would accept, without new claims about the writer.",
    answers.length
      ? "answers holds the questions they were asked and what they answered: read each answer with its question. An answer to a compromise question is a fallback they could accept, not their main request."
      : "",
    "Paragraph 3 (3 or 4 sentences): background. For a known federal program, law or national issue: what it is or does, who it affects, and how Congress is involved (laws, funding, oversight, war powers and so on).",
    input.news
      ? "news is a sourced brief on what is happening in Congress now: if the note is about it, say what is happening now using only its facts (such as a bill's name or a vote), and tie the request to it."
      : "",
    "For a local place, facility or project that news doesn't describe, never describe or speculate about it: instead explain in general terms how federal decisions (permits, funding, environmental review, land management, grants) can affect local places, and why the people who live nearby should be heard.",
    "Keep background factual and uncontroversial, the kind any encyclopedia would state. Never argue for a side, and never say who wins or loses in a contested debate.",
    "Make no claims about any specific local place, facility, project or street unless the note or news describes it: name it, say it matters to them and the people who live near it.",
    "Paragraph 4 (2 or 3 sentences): one clear, specific request that follows from the note (for a local place, ask whether any federal decision, funding or permit affects it and what they can do), then ask the legislator to reply with their position. Ask for a reply once, and ask any question only once.",
    "If they asked a question or their position isn't clear, keep it a question: don't pick a side or turn it into a demand; ask the legislator what they plan to do and why.",
    "Never invent anything about the writer: no job, identity, family, age, health, history, experiences or feelings they didn't express.",
    "No statistics, numbers, amounts, dates, quotes, bill names, or claims about the place or the legislator unless they appear in the note, answers or news.",
    "Never add opinions they didn't give, never make their position stronger or weaker, and never take a political side.",
    "The same text goes separately to each person in writingTo: address one reader as \"you\", never name a legislator, and don't assume whether the reader sits in the House or the Senate.",
    "Never mention the note, its length, or this request, never say what the writer did or didn't say, specify or know, and never comment on your own wording (no \"my note is brief\", no \"my position is simple\", no \"I haven't specified\", no \"I don't know whether\"). Don't thank them more than once.",
    `Don't include a greeting ("Dear …"), a sign-off, a signature or placeholders; the site adds the greeting and their name. Stay under ${limit} characters.`,
    'Return JSON {"message":string}.',
  ]
    .filter(Boolean)
    .join(" ");
  const user = {
    note: input.draft.slice(0, 4000),
    ...(answers.length ? { answers } : {}),
    writingTo: input.recipients,
    ...(input.place ? { place: input.place } : {}),
    ...(input.news ? { news: input.news.summary } : {}),
  };
  const sources = [...answers.map((a) => a.question), input.news?.summary ?? ""];
  const attempt = async (extra: string, more: Record<string, unknown>): Promise<string | null> => {
    const out = await chatJson<{ message?: unknown }>(llm, system + extra, { ...user, ...more }, { maxTokens: 1400, temperature: 0.4, fetchImpl, schema: FULLER_SCHEMA });
    const text = typeof out.message === "string" ? cleanFuller(out.message) : "";
    const problem = fullerProblem(input.draft, text, limit, sources);
    if (problem) input.onReject?.(problem, text);
    return problem ? null : text;
  };
  const first = await attempt("", {});
  // Models tend to write short: one more go, from their own draft, when it falls well short.
  const words = first ? wordCount(first) : 0;
  if (!first || words >= minWords - 15) return first;
  const longer = await attempt(
    ` earlier holds your first draft, which was only ${words} words. Rewrite it as a fuller letter of ${minWords} to ${maxWords} words: add the general background and why it matters, following every rule above. Add nothing about the writer.`,
    { earlier: first },
  ).catch(() => null);
  return longer && wordCount(longer) > words ? longer : first;
}

export { promptForOwnAi } from "./own-ai-prompt";
