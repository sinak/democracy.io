// "Find your words": a Socratic helper, not a ghostwriter. It asks grounding
// questions, then proposes small edits to the person's own text, each of which
// they accept or reject. Nothing here is stored or logged.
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

const numbersIn = (text: string) => (text.match(/\d[\d,.]*\d|\d/g) ?? []).map((n) => n.replace(/,/g, ""));

/**
 * Checks a fuller version before we offer it: it must be longer than the note, fit the
 * limit, and every number in it must come from the note or the news brief (a cheap guard
 * against made-up statistics, ages or dates).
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
  if (/^(dear|to the honorable)\b/i.test(text)) return null;
  const known = new Set([draft, ...sources].flatMap(numbersIn));
  if (numbersIn(text).some((n) => !known.has(n))) return null;
  return text;
}

/**
 * For a short note, a fuller version of the same message: the person's own points and
 * opinions, plus where they live, who they're writing to, a clear request and (when a
 * news brief matches) the sourced facts. It adds nothing about the person. Offered as a
 * whole, to use or ignore; null when the model's answer fails the checks.
 */
export async function fullerDraft(
  llm: LlmConfig,
  input: { draft: string; recipients: string[]; place?: string | null; maxLength: number; news?: NewsContext | null },
  fetchImpl?: typeof fetch,
): Promise<string | null> {
  const limit = Math.min(input.maxLength, 2000);
  const out = await chatJson<{ message?: unknown }>(
    llm,
    [
      "A constituent wrote a short note to their members of Congress and asked for help making it a complete message.",
      "Write that message in the first person, in their voice: plain, warm and direct, like a thoughtful neighbor, never stiff or flowery.",
      "Write 3 paragraphs and about 130 to 180 words. Every sentence must add something new: never restate a point in other words.",
      "Paragraph 1: they live in place (if given) and write as a constituent about the subject, stated in a sentence or two.",
      "Paragraph 2: their concern, keeping every point, detail and opinion they gave and their exact position (smooth the grammar).",
      "Then add two or three sentences of general, widely known background that explain why the subject matters: what a program, policy or place is for, who it affects, and what is at stake for people in their city or state.",
      "Keep that background factual and uncontroversial, the kind any encyclopedia would state, never an argument for a side.",
      "If the subject is a local place or project you don't recognize, never describe it or speculate about what it might be, and never say what you don't know or won't assume.",
      "Instead, name it, say it matters to them and the people who live near it, and ask the legislator a concrete question, such as whether any federal decision, funding or permit affects it and what they can do.",
      "Paragraph 3: one clear, specific request that follows from the note, then ask the legislator to reply with their position. Ask for a reply once, and ask any question only once.",
      "If the note doesn't make their position clear, don't pick one: ask the legislator what they plan to do and why.",
      "Never invent anything about the writer: no job, family, age, health, history, experiences or feelings they didn't express.",
      "No statistics, numbers, dates, quotes, bill names, or claims about the place or the legislator unless they appear in the note or in news.",
      "Never add opinions they didn't give, never make their position stronger or weaker, and never take a political side.",
      "Never mention the note, its length, or this request, and never comment on your own wording (no \"my note is brief\", no \"my position is simple\", no \"I don't want to assume\"). Don't thank them more than once.",
      input.news ? "news is a sourced brief on what is happening in Congress now. You may use its facts, such as a bill's name, if the note is clearly about it." : "",
      `Don't include a greeting ("Dear …") or a signature; the site adds those. Stay under ${limit} characters.`,
      'Return JSON {"message":string}.',
    ].join(" "),
    {
      note: input.draft.slice(0, 4000),
      writingTo: input.recipients,
      ...(input.place ? { place: input.place } : {}),
      ...(input.news ? { news: input.news.summary } : {}),
    },
    { maxTokens: 900, temperature: 0.4, fetchImpl, schema: FULLER_SCHEMA },
  );
  return validFuller(input.draft, out.message, limit, [input.place ?? "", input.news?.summary ?? ""]);
}

export { promptForOwnAi } from "./own-ai-prompt";
