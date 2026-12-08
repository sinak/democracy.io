// Minimal OpenRouter chat client returning parsed JSON. Message text sent here is
// never logged or stored by democracy.io.
export interface LlmConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export class LlmUnavailableError extends Error {}

type ChatOptions = { maxTokens?: number; temperature?: number; model?: string; fetchImpl?: typeof fetch };

/**
 * Asks for a JSON answer. A malformed or cut-off answer is retried once, since
 * models occasionally return one; a second failure is the caller's to handle.
 */
export async function chatJson<T>(cfg: LlmConfig, system: string, user: unknown, opts: ChatOptions = {}): Promise<T> {
  try {
    return await chatJsonOnce<T>(cfg, system, user, opts);
  } catch (e) {
    if (e instanceof InvalidJsonError) return chatJsonOnce<T>(cfg, system, user, opts);
    throw e;
  }
}

class InvalidJsonError extends LlmUnavailableError {}

async function chatJsonOnce<T>(
  cfg: LlmConfig,
  system: string,
  user: unknown,
  { maxTokens = 600, temperature = 0.2, model, fetchImpl = fetch }: ChatOptions,
): Promise<T> {
  if (!cfg.apiKey) throw new LlmUnavailableError("AI is not configured.");
  const res = await fetchImpl(`${(cfg.baseUrl ?? "https://openrouter.ai/api/v1").replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${cfg.apiKey}`,
      "HTTP-Referer": "https://democracy.io",
      "X-Title": "democracy.io",
    },
    body: JSON.stringify({
      model: model ?? cfg.model ?? "openai/gpt-6-luna",
      messages: [
        { role: "system", content: system },
        { role: "user", content: typeof user === "string" ? user : JSON.stringify(user) },
      ],
      response_format: { type: "json_object" },
      // Interactive tasks are short: keep a reasoning model's hidden thinking small so it
      // doesn't use up the token budget (a cut-off answer is invalid JSON) or add seconds.
      reasoning: { effort: "low" },
      max_tokens: maxTokens + 1000,
      temperature,
      // Only route to providers that don't store or train on prompts (privacy policy promise).
      provider: { data_collection: "deny" },
    }),
    signal: AbortSignal.timeout(30_000),
  }).catch((e: Error) => {
    throw new LlmUnavailableError(`AI request failed: ${e.name}`);
  });
  if (!res.ok) throw new LlmUnavailableError(`AI returned ${res.status}`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }> };
  const content = data.choices?.[0]?.message?.content;
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => p.text ?? "").join("") : "";
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(cleaned.slice(cleaned.indexOf("{"), cleaned.lastIndexOf("}") + 1)) as T;
  } catch {
    throw new InvalidJsonError("AI returned invalid JSON.");
  }
}
