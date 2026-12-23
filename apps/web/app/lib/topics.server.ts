// Picks each office's required topic option for a message, and a policy area for
// our own topic tracking. AI first; a keyword match is the fallback so sending
// never depends on the AI being up.
import { arr, chatJson, obj, str, type LlmConfig } from "./openrouter.server";
import { RelayUnavailableError, topicOptions, type LegislatorForm } from "./potc.server";

const TOPICS_SCHEMA = { name: "topics", schema: obj({ topics: arr(obj({ bioguideId: str, option: str })), policyArea: str }) };

export interface TopicRequest {
  bioguideId: string;
  options: Array<{ label: string; value: string }>;
}

const STOP = new Set("the a an and or of to in for on with my our your is are be this that it as at by from i we you".split(" "));

function words(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => w.length > 2 && !STOP.has(w))
      .map((w) => w.replace(/(ies|es|s)$/, "")),
  );
}

/** Best option by word overlap with the message; falls back to a general option, then the first. */
export function keywordPick(message: string, options: Array<{ label: string; value: string }>): string | undefined {
  if (!options.length) return undefined;
  const msg = words(message);
  let best = { score: 0, value: "" };
  for (const o of options) {
    let score = 0;
    for (const w of words(o.label)) if (msg.has(w)) score++;
    if (score > best.score) best = { score, value: o.value };
  }
  if (best.score > 0) return best.value;
  const general = options.find((o) => /general|other|miscellaneous/i.test(o.label));
  return (general ?? options[0]).value;
}

export async function suggestTopics(
  llm: LlmConfig,
  message: string,
  offices: TopicRequest[],
  policyAreas: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<{ perOffice: Record<string, string>; policyArea: string | null; source: "ai" | "keywords" }> {
  const fallback = () => ({
    perOffice: Object.fromEntries(
      offices.filter((o) => o.options.length).map((o) => [o.bioguideId, keywordPick(message, o.options)!]),
    ),
    policyArea: keywordPick(message, policyAreas.map((p) => ({ label: p, value: p }))) ?? null,
    source: "keywords" as const,
  });
  if (!message.trim() || message.trim().split(/\s+/).length < 7) return fallback();
  try {
    const out = await chatJson<{ topics?: Array<{ bioguideId: string; option: string }>; policyArea?: string }>(
      llm,
      [
        "You classify a constituent's message to Congress.",
        "Return JSON: {\"topics\":[{\"bioguideId\":string,\"option\":string}],\"policyArea\":string}.",
        "For each office choose exactly one option copied verbatim from its allowed options.",
        "policyArea must be copied verbatim from the given policy areas.",
        "Base choices only on the message. No extra keys.",
      ].join(" "),
      { message, offices: offices.map((o) => ({ bioguideId: o.bioguideId, allowedOptions: o.options.map((x) => x.label) })), policyAreas },
      { maxTokens: 400, temperature: 0, fetchImpl, schema: TOPICS_SCHEMA },
    );
    const fb = fallback();
    const perOffice: Record<string, string> = { ...fb.perOffice };
    for (const t of out.topics ?? []) {
      const office = offices.find((o) => o.bioguideId === t.bioguideId);
      const match = office?.options.find((o) => o.label.trim().toLowerCase() === String(t.option).trim().toLowerCase());
      if (match) perOffice[t.bioguideId] = match.value;
    }
    const pa = policyAreas.find((p) => p.toLowerCase() === String(out.policyArea ?? "").toLowerCase()) ?? fb.policyArea;
    return { perOffice, policyArea: pa, source: "ai" };
  } catch {
    return fallback();
  }
}

/** Longest topic value we pass on from the write page without checking it against the form. */
const MAX_TOPIC_VALUE = 120;

/**
 * The topic option to send an office: the person's pick if the form has it, else the
 * suggestion. When we couldn't read the form just now but the write page could, the
 * person's pick is trusted as is (Phantom checks it against the form anyway).
 */
export function chooseTopic(o: { chosen?: string; options: Array<{ value: string }>; suggested?: string; formUnread: boolean }): string | undefined {
  const chosen = o.chosen;
  if (chosen && o.options.some((x) => x.value === chosen)) return chosen;
  if (o.suggested) return o.suggested;
  if (o.formUnread && chosen?.trim() && chosen.length <= MAX_TOPIC_VALUE) return chosen;
  return undefined;
}

/**
 * An office's topic option for a message, by keywords. Greeting lines ("Dear Senator
 * Banks,") and our added signature are left out so a name can't match a topic ("Banking").
 */
export function topicFromForm(options: Array<{ label: string; value: string }>, text: string): string | undefined {
  const body = text
    // The signature we add (name, city) can't pick a topic either ("Banks", "Commerce, CA").
    .replace(/\n\nSincerely,\n[^\n]*(?:\n[^\n]*)?$/, "")
    .split("\n")
    .filter((line) => !/^dear\b.*,$/i.test(line.trim()))
    .join("\n");
  return keywordPick(body, options);
}

/**
 * Picks the topic for an office Phantom just said needs one. A form we couldn't read,
 * or a kept copy with no topic options (the office may have added one since), throws a
 * retryable error so the send waits in the queue instead of failing.
 */
export function topicAfterMissing(
  lookup: { forms: LegislatorForm[]; failed: string[]; cached: string[]; retryable?: boolean; nonRetryable?: string[] },
  bioguideId: string,
  text: string,
): string | undefined {
  const form = lookup.forms.find((f) => f.bioguideId === bioguideId);
  const wait = lookup.nonRetryable ? !lookup.nonRetryable.includes(bioguideId) : lookup.retryable !== false;
  if (!form || lookup.failed.includes(bioguideId)) throw new RelayUnavailableError("Form lookup failed", wait);
  const kept = lookup.cached.includes(bioguideId);
  // Phantom just said the office needs a topic, so a kept copy that says otherwise (no form,
  // or no topic options) may be out of date: wait for a live look rather than give up.
  if (!form.supported) {
    if (kept) throw new RelayUnavailableError("Form lookup failed (kept form says the office has no form)", wait);
    return undefined;
  }
  const options = topicOptions(form);
  if (!options.length && kept) throw new RelayUnavailableError("Form lookup failed (kept form has no topic options)", wait);
  return topicFromForm(options, text);
}
