// Turns a short WAV voice note into text with Whisper on Cloudflare Workers AI.
// The audio is passed straight through: we never store or log it, or the text.

export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";

/** The only format the page sends: 16 kHz, 16-bit, mono PCM (see encodeWav in app/lib/voice.ts). */
export const WAV_RATE = 16_000;
/** The page sends a phrase at a time, never more than 20 seconds; allow a little slack. */
export const MAX_SECONDS = 30;
export const MAX_WAV_BYTES = 44 + MAX_SECONDS * WAV_RATE * 2;

/**
 * Checks the WAV header is exactly what the page writes, so only plain, short audio
 * reaches the model (no compressed audio hiding minutes in a small file).
 * Returns the audio length in seconds, or null.
 */
export function wavSeconds(bytes: Uint8Array): number | null {
  if (bytes.length < 44) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE" || tag(12) !== "fmt " || tag(36) !== "data") return null;
  const pcm = v.getUint32(16, true) === 16 && v.getUint16(20, true) === 1;
  const mono16k = v.getUint16(22, true) === 1 && v.getUint32(24, true) === WAV_RATE && v.getUint16(34, true) === 16;
  const dataBytes = v.getUint32(40, true);
  if (!pcm || !mono16k || dataBytes !== bytes.length - 44 || dataBytes % 2) return null;
  const seconds = dataBytes / 2 / WAV_RATE;
  return seconds > 0 && seconds <= MAX_SECONDS ? seconds : null;
}

/** Base64 without node:buffer, in chunks so big files don't overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

interface WhisperSegment {
  text?: unknown;
  no_speech_prob?: unknown;
  avg_logprob?: unknown;
}
interface WhisperOutput {
  text?: unknown;
  segments?: WhisperSegment[];
  transcription_info?: { duration_after_vad?: unknown };
}

/**
 * The words from Whisper's answer, leaving out segments it thinks are not speech
 * (where it tends to invent "Thank you." and the like).
 */
export function wordsFrom(out: WhisperOutput | null | undefined): string {
  if (!out) return "";
  if (out.transcription_info?.duration_after_vad === 0) return "";
  if (Array.isArray(out.segments) && out.segments.length) {
    return out.segments
      .filter((seg) => {
        const noSpeech = Number(seg.no_speech_prob);
        const logprob = Number(seg.avg_logprob);
        return !(noSpeech > 0.6 && logprob < -0.8) && !(noSpeech > 0.9);
      })
      .map((seg) => (typeof seg.text === "string" ? seg.text.trim() : ""))
      .filter(Boolean)
      .join(" ");
  }
  return typeof out.text === "string" ? out.text.trim() : "";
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
    return wordsFrom((await res.json()) as WhisperOutput);
  }
  if (backend.ai) {
    const out = (await backend.ai.run(WHISPER_MODEL, {
      audio: toBase64(bytes),
      task: "transcribe",
      language: "en",
      // Each phrase stands alone; conditioning on earlier text invites repeated or invented words.
      condition_on_previous_text: false,
      // Skips silence and noise before the model sees it (tested: silence and noise come back empty).
      vad_filter: true,
    })) as WhisperOutput;
    return wordsFrom(out);
  }
  throw new Error("No transcription backend");
}

/** Reads a request body, giving up as soon as it passes `max` bytes. */
export async function readCapped(request: Request, max: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}
