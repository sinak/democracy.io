// Minimal OpenRouter chat client returning parsed JSON. Message text sent here is
// never logged or stored by democracy.io.
export interface LlmConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export class LlmUnavailableError extends Error {}

export async function chatJson<T>(
  cfg: LlmConfig,
  system: string,
  user: unknown,
  { maxTokens = 600, temperature = 0.2, model, fetchImpl = fetch }: { maxTokens?: number; temperature?: number; model?: string; fetchImpl?: typeof fetch } = {},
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
      model: model ?? cfg.model ?? "google/gemma-4-31b-it",
      messages: [
        { role: "system", content: system },
        { role: "user", content: typeof user === "string" ? user : JSON.stringify(user) },
      ],
      response_format: { type: "json_object" },
      max_tokens: maxTokens,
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
    return JSON.parse(cleaned) as T;
  } catch {
    throw new LlmUnavailableError("AI returned invalid JSON.");
  }
}
