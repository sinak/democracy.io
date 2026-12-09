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

/** Under this many words, a message is thin enough that we also offer a fuller version. */
export const THIN_WORDS = 90;

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function isThin(draft: string): boolean {
  return wordCount(draft) < THIN_WORDS;
}

const NUMBER_WORDS: Record<string, string> = {
  two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  eleven: "11", twelve: "12", fifteen: "15", twenty: "20", thirty: "30", forty: "40", fifty: "50", hundred: "100",
};
/** Numbers in a text, as digits ("three" and "3" are the same number). "One" is left out: "one of", "no one". */
function numbersIn(text: string): string[] {
  const digits = (text.match(/\d+(?:,\d{3})*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, ""));
  const words = (text.toLowerCase().match(/\b[a-z]+\b/g) ?? []).filter((w) => w in NUMBER_WORDS).map((w) => NUMBER_WORDS[w]);
  return [...digits, ...words];
}

// Words that make a statistic without a digit: allowed only if the note or brief uses them.
const QUANTITY_WORDS = /\b(percent|percentage|million|millions|billion|billions|trillion|thousand|thousands|hundreds|dozens|half|majority|most americans)\b/gi;
// Personal details we must never add, like "As a nurse", "I'm a veteran" or "my son".
const IDENTITY =
  "parent|mother|father|mom|dad|grandparent|grandmother|grandfather|teacher|nurse|doctor|physician|veteran|student|farmer|rancher|retiree|senior|worker|employee|owner|homeowner|renter|tenant|caregiver|immigrant|patient|survivor|scientist|engineer|lawyer|pastor|firefighter|officer|mechanic|driver|small";
const SELF_CLAIM = new RegExp(`\\b(?:as an?|i am an?|i'm an?|i work as an?)\\s+(?:[a-z-]+\\s+)?(${IDENTITY})\\b`, "gi");
const FAMILY = /\bmy\s+(son|sons|daughter|daughters|kid|kids|child|children|husband|wife|partner|mother|father|mom|dad|parents|grandchildren|grandkids|family|job|business|employer|patients|students|school|doctor|home|house|rent|mortgage)\b/gi;
const words = (re: RegExp, text: string) => [...text.matchAll(re)].map((m) => (m[1] ?? m[0]).toLowerCase());

/**
 * Checks a fuller version before we offer it. It must be longer than the note and fit the
 * limit; have no greeting, sign-off or [placeholder]; and use no number, quantity word,
 * "as a …" identity or "my son"-style detail that isn't in the note or the news brief.
 * A cheap guard against made-up statistics and personal facts, on top of the prompt.
 */
export function validFuller(draft: string, fuller: unknown, maxLength: number, sources: string[] = []): string | null {
  if (typeof fuller !== "string") return null;
  const text = fuller
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text || text.length > maxLength) return null;
  if (wordCount(text) < wordCount(draft) + 15) return null;
  // The site adds the greeting and signature; a model that adds its own would double them.
  if (/^(?:dear|to the honorable|(?:senator|representative|congress(?:man|woman|member)|rep\.|sen\.)\s+\S+,)/i.test(text)) return null;
  if (/\n\s*(?:sincerely|respectfully|(?:best|warm|kind)\s+regards|yours\s+truly|thank you,)\s*[,.]?\s*(\n|$)/i.test(text)) return null;
  if (/\[[^\]]{1,40}\]/.test(text)) return null;
  const known = [draft, ...sources].join("\n");
  const knownLower = known.toLowerCase();
  const knownNumbers = new Set(numbersIn(known));
  if (numbersIn(text).some((n) => !knownNumbers.has(n))) return null;
  if (words(QUANTITY_WORDS, text).some((w) => !knownLower.includes(w))) return null;
  const claimed = [...words(SELF_CLAIM, text), ...words(FAMILY, text)];
  if (claimed.some((w) => !new RegExp(`\\b${w}`, "i").test(draft))) return null;
  return text;
}

/** Shortest limit (characters) worth writing a fuller version for. */
const MIN_FULLER_LIMIT = 600;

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
  },
  fetchImpl?: typeof fetch,
): Promise<string | null> {
  const limit = Math.min(input.maxLength, 2000);
  if (limit < MIN_FULLER_LIMIT) return null;
  const maxWords = Math.min(170, Math.floor(limit / 7));
  const answers = (input.answers ?? []).filter((a) => a.answer.trim()).slice(0, 5);
  const out = await chatJson<{ message?: unknown }>(
    llm,
    [
      "A constituent wrote a short note to their members of Congress and asked for help making it a complete message.",
      "Write that message in the first person, in their voice: plain, warm and direct, like a thoughtful neighbor, never stiff or flowery.",
      `Write 3 paragraphs and about ${Math.min(110, maxWords - 20)} to ${maxWords} words. Every sentence must add something new: never restate a point in other words.`,
      "Paragraph 1: they live in place (if given) and write as a constituent about the subject, in a sentence or two.",
      "Paragraph 2: their concern, keeping every point, detail and opinion they gave and their exact position (smooth the grammar).",
      answers.length
        ? "answers holds the questions they were asked and what they answered: read each answer with its question. An answer to a compromise question is a fallback they could accept, not their main request."
        : "",
      "Then add one to three sentences of general background that explain what the subject is: what a federal program, law or issue does and who it affects.",
      "Keep that background factual and uncontroversial, the kind any encyclopedia would state. Never argue for a side, and never say who wins or loses in a contested debate.",
      "Make no claims about any specific local place, facility, project or street unless the note or news describes it: name it, say it matters to them and the people who live near it,",
      "and ask the legislator a concrete question, such as whether any federal decision, funding or permit affects it and what they can do. Never describe or speculate about it.",
      "Paragraph 3: one clear, specific request that follows from the note, then ask the legislator to reply with their position. Ask for a reply once, and ask any question only once.",
      "If they asked a question or their position isn't clear, keep it a question: don't pick a side or turn it into a demand; ask the legislator what they plan to do and why.",
      "Never invent anything about the writer: no job, identity, family, age, health, history, experiences or feelings they didn't express.",
      "No statistics, numbers, amounts, dates, quotes, bill names, or claims about the place or the legislator unless they appear in the note, answers or news.",
      "Never add opinions they didn't give, never make their position stronger or weaker, and never take a political side.",
      "The same text goes separately to each person in writingTo: address one reader as \"you\", never name a legislator, and don't assume whether the reader sits in the House or the Senate.",
      "Never mention the note, its length, or this request, and never comment on your own wording (no \"my note is brief\", no \"my position is simple\", no \"I don't want to assume\"). Don't thank them more than once.",
      input.news ? "news is a sourced brief on what is happening in Congress now. You may use its facts, such as a bill's name, if the note is clearly about it." : "",
      `Don't include a greeting ("Dear …"), a sign-off, a signature or placeholders; the site adds the greeting and their name. Stay under ${limit} characters.`,
      'Return JSON {"message":string}.',
    ].join(" "),
    {
      note: input.draft.slice(0, 4000),
      ...(answers.length ? { answers } : {}),
      writingTo: input.recipients,
      ...(input.place ? { place: input.place } : {}),
      ...(input.news ? { news: input.news.summary } : {}),
    },
    { maxTokens: 900, temperature: 0.4, fetchImpl, schema: FULLER_SCHEMA },
  );
  const sources = [...answers.map((a) => a.question), input.news?.summary ?? ""];
  return validFuller(input.draft, out.message, limit, sources);
}

export { promptForOwnAi } from "./own-ai-prompt";
