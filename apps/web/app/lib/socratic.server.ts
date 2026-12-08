// "Find your words": a Socratic helper, not a ghostwriter. It asks grounding
// questions, then proposes small edits to the person's own text, each of which
// they accept or reject. Nothing here is stored or logged.
import { arr, chatJson, nullable, obj, str, type LlmConfig } from "./openrouter.server";

const QUESTIONS_SCHEMA = { name: "questions", schema: obj({ questions: arr(str), topicId: nullable(str) }) };
const EDITS_SCHEMA = { name: "edits", schema: obj({ edits: arr(obj({ original: str, replacement: str, reason: str })) }) };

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

export { promptForOwnAi } from "./own-ai-prompt";
