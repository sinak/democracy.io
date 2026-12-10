/**
 * Voice notes: the parts that don't need a browser, so they can be unit tested.
 *
 * The page records from the microphone the person picked, shows a level meter,
 * and cuts the audio at natural pauses. Each piece is sent to /api/transcribe as
 * a small 16 kHz WAV file, so words land in the notes box a sentence at a time.
 */

/** Whisper works at 16 kHz; sending more is wasted bandwidth. */
export const TARGET_RATE = 16_000;

/** A voice note stops by itself after this long. */
export const MAX_RECORDING_MS = 3 * 60_000;

/** Resample a block to TARGET_RATE: a box filter going down (enough for speech), linear going up. */
export function downsample(input: Float32Array, inRate: number, outRate = TARGET_RATE): Float32Array {
  if (inRate === outRate) return input.slice();
  const ratio = inRate / outRate;
  const out = new Float32Array(Math.floor(input.length / ratio));
  if (ratio < 1) {
    // A Bluetooth headset can run the audio at 8 kHz.
    for (let i = 0; i < out.length; i++) {
      const x = i * ratio;
      const j = Math.floor(x);
      const next = input[Math.min(j + 1, input.length - 1)];
      out[i] = input[j] + (next - input[j]) * (x - j);
    }
    return out;
  }
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = end > start ? sum / (end - start) : 0;
  }
  return out;
}

/** Root-mean-square loudness of a block, 0 (silence) to 1 (full scale). */
export function rms(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** A 16-bit mono PCM WAV file: the one format every speech service accepts. */
export function encodeWav(samples: Float32Array, rate = TARGET_RATE): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

/** Loudness (RMS) above which a block counts as someone speaking, whatever the room noise. */
export const MIN_SPEECH_LEVEL = 0.008;
/** Below this the microphone is sending (near) digital silence: muted, or the wrong device. */
export const DEAD_MIC_LEVEL = 0.0004;

export interface SegmenterOptions {
  /** Silence that ends a phrase and sends it off. */
  pauseMs?: number;
  /** Past this length, a phrase is sent at the next short dip between words. */
  softMaxMs?: number;
  /** A phrase is sent anyway once it gets this long. */
  maxSegmentMs?: number;
  /** Speech shorter than this (a cough, a click) isn't worth sending. */
  minSpeechMs?: number;
  /** Audio kept before the first loud block, so the first syllable isn't cut. */
  preRollMs?: number;
  /** The first moments after the mic opens often hold a click; they don't count as sound. */
  settleMs?: number;
}

/** The background-noise floor never rises past this, so a talker's own voice can't raise the bar out of reach. */
const MAX_NOISE_FLOOR = 0.008;

/**
 * Splits a stream of 16 kHz audio blocks into phrases at natural pauses.
 * push() returns a finished phrase (samples) when one is ready; flush() returns
 * whatever is left when recording stops. Phrases without enough speech are dropped,
 * which also keeps the speech model from "hearing" words in silence.
 */
export class Segmenter {
  private readonly pause: number;
  private readonly softMax: number;
  private readonly max: number;
  private readonly minSpeech: number;
  private readonly preRoll: number;
  private settle: number;
  private blocks: Float32Array[] = [];
  private length = 0;
  private speech = 0;
  private silenceRun = 0;
  private loudRun = 0;
  private noiseFloor = 0.002;
  /** The loudest block so far, to tell "nobody spoke" from "the mic is dead". */
  peak = 0;
  /** Whether the last block counted as speech (drives the meter's colour). */
  speaking = false;
  /** Phrases handed out so far. */
  phrases = 0;

  constructor(opts: SegmenterOptions = {}) {
    const ms = (n: number) => Math.round((n / 1000) * TARGET_RATE);
    this.pause = ms(opts.pauseMs ?? 700);
    this.softMax = ms(opts.softMaxMs ?? 12_000);
    this.max = ms(opts.maxSegmentMs ?? 20_000);
    this.minSpeech = ms(opts.minSpeechMs ?? 250);
    this.preRoll = ms(opts.preRollMs ?? 300);
    this.settle = ms(opts.settleMs ?? 150);
  }

  /** Is this loudness speech, given the room's background noise? */
  isSpeech(level: number): boolean {
    return level > Math.max(MIN_SPEECH_LEVEL, this.noiseFloor * 3);
  }

  push(block: Float32Array, level = rms(block)): Float32Array | null {
    if (this.settle > 0) {
      this.settle -= block.length;
      return null;
    }
    this.peak = Math.max(this.peak, level);
    const loud = this.isSpeech(level);
    // The floor drops fast to quiet blocks and creeps up slowly (more slowly while
    // someone talks), so steady noise like a fan stops counting as speech after a few seconds.
    const rise = loud ? 0.002 : 0.02;
    this.noiseFloor = Math.min(
      MAX_NOISE_FLOOR,
      level < this.noiseFloor ? (level + this.noiseFloor) / 2 : this.noiseFloor + (level - this.noiseFloor) * rise,
    );
    this.loudRun = loud ? this.loudRun + block.length : 0;
    // Once a phrase is under way, one loud block (a breath, a click) doesn't end a pause: it takes ~80 ms.
    const speaking = loud && (this.silenceRun < this.pause / 2 || this.loudRun >= 1200);
    this.speaking = speaking;
    this.blocks.push(block);
    this.length += block.length;
    if (speaking) {
      this.speech += block.length;
      this.silenceRun = 0;
    } else {
      this.silenceRun += block.length;
    }
    if (!this.speech) {
      // Nothing said yet: keep only a short pre-roll.
      while (this.blocks.length > 1 && this.length - this.blocks[0].length >= this.preRoll) {
        this.length -= this.blocks.shift()!.length;
      }
      return null;
    }
    const dip = TARGET_RATE / 5; // 200 ms
    if (this.silenceRun >= this.pause || (this.length >= this.softMax && this.silenceRun >= dip) || this.length >= this.max) {
      return this.cut();
    }
    return null;
  }

  flush(): Float32Array | null {
    return this.speech ? this.cut() : null;
  }

  private cut(): Float32Array | null {
    const enough = this.speech >= this.minSpeech;
    const out = new Float32Array(this.length);
    let at = 0;
    for (const b of this.blocks) {
      out.set(b, at);
      at += b.length;
    }
    this.blocks = [];
    this.length = 0;
    this.speech = 0;
    this.silenceRun = 0;
    if (!enough) return null;
    this.phrases++;
    return out;
  }
}

/**
 * Lines Whisper is known to invent from silence or noise (it learned them from video
 * subtitles). Dropped only when they are the whole phrase. Ordinary words such as
 * "Thank you." are kept: the server already skips audio the model thinks isn't speech.
 */
const PHANTOM_PHRASES = new Set([
  "you",
  "thank you for watching",
  "thanks for watching",
  "thank you so much for watching",
  "thank you for watching and see you next time",
  "please subscribe",
  "like and subscribe",
]);

/** Sound tags Whisper writes in brackets or parentheses: [Music], (upbeat music), (sighs). */
const SOUND_TAG = /\[[^\]]*\]|\((?:[^)]*\b(?:music|applause|laugh\w*|sigh\w*|cough\w*|silence|noise|inaudible|blank|static|breath\w*|clears throat)\b[^)]*)\)/gi;

/** Tidy one phrase from the speech model: drop sound tags and subtitle watermarks. */
export function cleanTranscript(text: string): string {
  const t = text.replace(SOUND_TAG, " ").replace(/\s+/g, " ").trim();
  const bare = t.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
  if (!bare || PHANTOM_PHRASES.has(bare)) return "";
  if (/\b(subtitles|captions|transcribed|translated) by\b|amara\.org/i.test(t)) return "";
  return t;
}

/**
 * Joins a new phrase onto the notes, with a space. When the speech model starts the
 * phrase in lower case, it heard the sentence carry on, so a period it put at the end
 * of the last phrase (it ends every phrase with one) is dropped.
 */
export function appendPhrase(notes: string, phrase: string): string {
  if (!phrase) return notes;
  if (!notes.trim()) return phrase;
  if (/^[a-z]/.test(phrase)) notes = notes.replace(/(\w\w)\.(\s*)$/, "$1$2");
  return /\s$/.test(notes) ? notes + phrase : `${notes} ${phrase}`;
}

/** The text a run of phrases put in the box (see appendPhrase). */
export function draftOf(phrases: string[]): string {
  return phrases.reduce((acc, p) => appendPhrase(acc, p), "");
}

/**
 * Swaps the last copy of `draft` in the notes for `tidy`. If the person has edited
 * those words meanwhile, the draft isn't found and their edit is kept as it is.
 */
export function replaceDraft(notes: string, draft: string, tidy: string): string {
  const at = notes.lastIndexOf(draft);
  if (!draft || at < 0) return notes;
  return notes.slice(0, at) + tidy + notes.slice(at + draft.length);
}

/** What to tell the person when the browser won't give us the microphone. */
export function micErrorMessage(name: string): string {
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "Microphone access is blocked. Allow it for this site (the icon by the address bar, or Website Settings on an iPhone). On a Mac, also check System Settings, Privacy & Security, Microphone. Or type instead.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "We couldn't find a microphone. Plug one in or turn it on, then try again. Or type instead.";
    case "NotReadableError":
    case "TrackStartError":
      return "Your microphone is busy or turned off. Close other apps that may be using it (like a video call), then try again.";
    case "OverconstrainedError":
      return "That microphone isn't available any more. Pick another one and try again.";
    case "SecurityError":
      return "Your browser doesn't allow microphone access on this page. You can type instead.";
    default:
      return "We couldn't start the microphone. You can type instead.";
  }
}

/** "MacBook Pro Microphone (Built-in)" → "MacBook Pro Microphone". Chrome's "Default - X" entry stays readable. */
export function micLabel(label: string, index: number): string {
  const l = label.replace(/\s*\((?:Built-in|[0-9a-f]{4}:[0-9a-f]{4})\)\s*$/i, "").trim();
  return l || `Microphone ${index + 1}`;
}

/** m:ss for the recording timer. */
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
