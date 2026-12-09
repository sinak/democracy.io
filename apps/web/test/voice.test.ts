import { describe, expect, it, vi } from "vitest";
import {
  Segmenter,
  TARGET_RATE,
  appendPhrase,
  cleanTranscript,
  clock,
  downsample,
  encodeWav,
  micErrorMessage,
  micLabel,
  rms,
} from "../app/lib/voice";
import { looksLikeWav, transcribeWav, WHISPER_MODEL } from "../app/lib/transcribe.server";

/** 40 ms of audio at 16 kHz: a sine at the given loudness (RMS), or silence. */
const BLOCK = 640;
function tone(level: number): Float32Array {
  const amp = level * Math.SQRT2;
  return Float32Array.from({ length: BLOCK }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / TARGET_RATE));
}
const blocksFor = (ms: number) => Math.round(ms / 40);
function feed(seg: Segmenter, level: number, ms: number): Float32Array[] {
  const out: Float32Array[] = [];
  for (let i = 0; i < blocksFor(ms); i++) {
    const p = seg.push(tone(level));
    if (p) out.push(p);
  }
  return out;
}

/** Talking: loud syllables with short quiet gaps between words, as real speech has. */
function talk(seg: Segmenter, ms: number): Float32Array[] {
  const out: Float32Array[] = [];
  for (let i = 0; i < blocksFor(ms); i++) {
    const p = seg.push(tone(i % 5 === 4 ? 0.002 : 0.05));
    if (p) out.push(p);
  }
  return out;
}

describe("Segmenter", () => {
  it("sends a phrase after a pause, keeping a short lead-in", () => {
    const seg = new Segmenter();
    expect(feed(seg, 0.001, 2000)).toEqual([]);
    expect(feed(seg, 0.05, 1500)).toEqual([]);
    const phrases = feed(seg, 0.001, 800);
    expect(phrases).toHaveLength(1);
    const seconds = phrases[0].length / TARGET_RATE;
    // ~0.3 s lead-in + 1.5 s speech + ~0.7 s pause; not the 2 s of silence before.
    expect(seconds).toBeGreaterThan(2.3);
    expect(seconds).toBeLessThan(2.7);
  });

  it("splits long talk without pauses", () => {
    const seg = new Segmenter({ maxSegmentMs: 5000 });
    expect(talk(seg, 12_000)).toHaveLength(2);
    expect(seg.flush()).not.toBeNull();
  });

  it("drops clicks and coughs too short to be words", () => {
    const seg = new Segmenter();
    feed(seg, 0.001, 500);
    feed(seg, 0.2, 80);
    expect(feed(seg, 0.001, 1000)).toEqual([]);
  });

  it("sends nothing for silence, and remembers how loud the mic got", () => {
    const seg = new Segmenter();
    feed(seg, 0, 3000);
    expect(seg.flush()).toBeNull();
    expect(seg.peak).toBe(0);
    expect(seg.speechHeard).toBe(0);
  });

  it("doesn't mistake steady room noise for speech", () => {
    const seg = new Segmenter();
    // A noisy room (fan) just above the absolute threshold: the floor adapts and nothing is sent.
    expect(feed(seg, 0.009, 1000).length).toBeLessThanOrEqual(1);
    expect(feed(seg, 0.009, 4000)).toEqual([]);
    // Then real speech, well above the room, is picked up.
    feed(seg, 0.08, 1200);
    expect(feed(seg, 0.009, 900)).toHaveLength(1);
  });

  it("flushes what was said when recording stops mid-sentence", () => {
    const seg = new Segmenter();
    feed(seg, 0.05, 1000);
    const last = seg.flush();
    expect(last).not.toBeNull();
    expect(seg.flush()).toBeNull();
  });
});

describe("audio helpers", () => {
  it("downsamples 48 kHz to 16 kHz", () => {
    const out = downsample(new Float32Array(4800).fill(0.5), 48_000);
    expect(out.length).toBe(1600);
    expect(out[10]).toBeCloseTo(0.5);
  });
  it("handles 44.1 kHz", () => {
    expect(downsample(new Float32Array(44_100), 44_100).length).toBe(16_000);
  });
  it("measures loudness", () => {
    expect(rms(new Float32Array(10))).toBe(0);
    expect(rms(tone(0.1))).toBeCloseTo(0.1, 2);
  });
  it("writes a WAV file the server accepts", () => {
    const wav = new Uint8Array(encodeWav(new Float32Array([0, 1, -1, 0.5])));
    expect(wav.length).toBe(44 + 8);
    expect(looksLikeWav(wav)).toBe(true);
    const v = new DataView(wav.buffer);
    expect(v.getUint32(24, true)).toBe(16_000);
    expect(v.getInt16(46, true)).toBe(32767);
    expect(v.getInt16(48, true)).toBe(-32768);
    expect(looksLikeWav(new TextEncoder().encode("x".repeat(100)))).toBe(false);
  });
});

describe("cleanTranscript", () => {
  it("keeps real words", () => {
    expect(cleanTranscript(" My kid's school has one counselor. ")).toBe("My kid's school has one counselor.");
  });
  it("drops what Whisper invents in silence", () => {
    for (const t of ["Thank you.", " you", "Thanks for watching!", "[BLANK_AUDIO]", "(upbeat music)", "Subtitles by the Amara.org community", ""]) {
      expect(cleanTranscript(t)).toBe("");
    }
  });
  it("strips sound tags inside a phrase", () => {
    expect(cleanTranscript("[Music] We need more nurses")).toBe("We need more nurses");
  });
});

describe("small helpers", () => {
  it("appends phrases with one space", () => {
    expect(appendPhrase("", "Hello.")).toBe("Hello.");
    expect(appendPhrase("Hello.", "Second.")).toBe("Hello. Second.");
    expect(appendPhrase("Hello. ", "Second.")).toBe("Hello. Second.");
    expect(appendPhrase("Hello.", "")).toBe("Hello.");
  });
  it("names microphones readably", () => {
    expect(micLabel("MacBook Pro Microphone (Built-in)", 0)).toBe("MacBook Pro Microphone");
    expect(micLabel("Yeti Stereo Microphone (046d:0aba)", 1)).toBe("Yeti Stereo Microphone");
    expect(micLabel("", 2)).toBe("Microphone 3");
  });
  it("explains microphone errors", () => {
    expect(micErrorMessage("NotAllowedError")).toMatch(/blocked/);
    expect(micErrorMessage("NotReadableError")).toMatch(/busy/);
    expect(micErrorMessage("whatever")).toMatch(/type instead/);
  });
  it("formats the timer", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(65_400)).toBe("1:05");
  });
});

describe("transcribeWav", () => {
  const wav = new Uint8Array(encodeWav(new Float32Array(1600)));
  it("sends base64 WAV to Whisper in English", async () => {
    const run = vi.fn(async () => ({ text: " Hello there." }));
    expect(await transcribeWav(wav, { ai: { run } })).toBe(" Hello there.");
    const [model, input] = run.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(model).toBe(WHISPER_MODEL);
    expect(input.language).toBe("en");
    expect(Buffer.from(String(input.audio), "base64").subarray(0, 4).toString()).toBe("RIFF");
  });
  it("prefers the local stand-in when one is set", async () => {
    const run = vi.fn();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ text: "stand-in" }));
    expect(await transcribeWav(wav, { ai: { run }, devUrl: "http://localhost:8799/transcribe" })).toBe("stand-in");
    expect(run).not.toHaveBeenCalled();
    fetchMock.mockRestore();
  });
  it("fails loudly with no backend", async () => {
    await expect(transcribeWav(wav, {})).rejects.toThrow();
  });
});
