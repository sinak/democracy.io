// Turns a short WAV voice note into text with Whisper on Cloudflare Workers AI.
// The audio is passed straight through: we never store or log it, or the text.

export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";

/** About 30 seconds of 16 kHz 16-bit mono audio, plus room for the header. */
export const MAX_WAV_BYTES = 1_100_000;

/** A RIFF/WAVE header, so only audio goes to the model. */
export function looksLikeWav(bytes: Uint8Array): boolean {
  if (bytes.length < 44) return false;
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  return tag(0) === "RIFF" && tag(8) === "WAVE";
}

/** Base64 without node:buffer, in chunks so big files don't overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

interface AiLike {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export async function transcribeWav(
  bytes: Uint8Array,
  backend: { ai?: AiLike | null; devUrl?: string | null },
): Promise<string> {
  if (backend.devUrl) {
    // Local development: a stand-in service (dev-fixtures/mock-services.mjs). Checked first,
    // because the AI binding exists locally too but needs a Cloudflare login.
    const res = await fetch(backend.devUrl, { method: "POST", headers: { "content-type": "audio/wav" }, body: bytes.slice().buffer });
    if (!res.ok) throw new Error(`transcribe stand-in ${res.status}`);
    const out = (await res.json()) as { text?: unknown };
    return typeof out.text === "string" ? out.text : "";
  }
  if (backend.ai) {
    const out = (await backend.ai.run(WHISPER_MODEL, {
      audio: toBase64(bytes),
      task: "transcribe",
      language: "en",
      // Each phrase stands alone; conditioning on earlier text invites repeated or invented words.
      condition_on_previous_text: false,
      vad_filter: true,
    })) as { text?: unknown };
    return typeof out?.text === "string" ? out.text : "";
  }
  throw new Error("No transcription backend");
}
