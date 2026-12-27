// Minimal OpenRouter chat client returning parsed JSON. Message text sent here is
// never logged or stored by Democracy.io.
export interface LlmConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export class LlmUnavailableError extends Error {}

/** A JSON Schema for the answer, in OpenAI strict mode: every property required, no extras. */
export interface JsonSchema {
  name: string;
  schema: Record<string, unknown>;
}

type ChatOptions = {
  timeoutMs?: number;
  /** A single schema-constrained request. The caller owns retries and fallback. */
  strictOnce?: boolean;
  maxTokens?: number;
  temperature?: number;
  model?: string;
  fetchImpl?: typeof fetch;
  schema?: JsonSchema;
};

// Helpers for strict-mode schemas.
export const str = { type: "string" };
export const nullable = (t: Record<string, unknown>) => ({ anyOf: [t, { type: "null" }] });
export const arr = (items: Record<string, unknown>) => ({ type: "array", items });
export const obj = (properties: Record<string, Record<string, unknown>>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

/**
 * Asks for a JSON answer. A malformed or cut-off answer is retried once, since
 * models occasionally return one; a second failure is the caller's to handle.
 */
export async function chatJson<T>(cfg: LlmConfig, system: string, user: unknown, opts: ChatOptions = {}): Promise<T> {
  if (opts.strictOnce) return chatJsonRequest<T>(cfg, system, user, opts, true);
  try {
    return await chatJsonOnce<T>(cfg, system, user, opts);
  } catch (e) {
    if (e instanceof InvalidJsonError) return chatJsonOnce<T>(cfg, system, user, opts);
    throw e;
  }
}

class InvalidJsonError extends LlmUnavailableError {}

async function chatJsonOnce<T>(cfg: LlmConfig, system: string, user: unknown, opts: ChatOptions): Promise<T> {
  if (!opts.schema) return chatJsonRequest<T>(cfg, system, user, opts, false);
  try {
    return await chatJsonRequest<T>(cfg, system, user, opts, true);
  } catch (e) {
    // No provider for this model enforces schemas: fall back to plain JSON mode.
    if (e instanceof NoStructuredOutputsError) return chatJsonRequest<T>(cfg, system, user, opts, false);
    throw e;
  }
}

class NoStructuredOutputsError extends LlmUnavailableError {}

async function chatJsonRequest<T>(
  cfg: LlmConfig,
  system: string,
  user: unknown,
  { timeoutMs = 30_000, maxTokens = 600, temperature = 0.2, model, fetchImpl = fetch, schema }: ChatOptions,
  strict: boolean,
): Promise<T> {
  if (!cfg.apiKey) throw new LlmUnavailableError("AI is not configured.");
  const res = await fetchImpl(`${(cfg.baseUrl ?? "https://openrouter.ai/api/v1").replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${cfg.apiKey}`,
      "HTTP-Referer": "https://democracy.io",
      "X-Title": "Democracy.io",
    },
    body: JSON.stringify({
      model: model ?? cfg.model ?? "openai/gpt-6-luna",
      messages: [
        { role: "system", content: system },
        { role: "user", content: typeof user === "string" ? user : JSON.stringify(user) },
      ],
      // Structured outputs: the provider constrains the answer to our schema, and
      // require_parameters routes only to providers that can. Response healing
      // repairs small defects (a missing bracket, text around the JSON).
      response_format:
        strict && schema ? { type: "json_schema", json_schema: { name: schema.name, strict: true, schema: schema.schema } } : { type: "json_object" },
      plugins: [{ id: "response-healing" }],
      // Interactive tasks are short: keep a reasoning model's hidden thinking small so it
      // doesn't use up the token budget (a cut-off answer is invalid JSON) or add seconds.
      reasoning: { effort: "low" },
      max_tokens: maxTokens + 1000,
      // With require_parameters, sending temperature filters out every endpoint of
      // models that don't take it (GPT-6 Luna, Haiku 5.5), which would cost us
      // structured outputs. The schema already pins the shape, so drop it when strict.
      ...(strict ? {} : { temperature }),
      // Only route to providers that don't store or train on prompts (privacy policy promise).
      provider: { data_collection: "deny", ...(strict ? { require_parameters: true } : {}) },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((e: Error) => {
    throw new LlmUnavailableError(`AI request failed: ${e.name}`);
  });
  if (strict && res.status === 404) throw new NoStructuredOutputsError("No provider supports structured outputs for this model.");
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
