import { describe, expect, it, vi } from "vitest";
import {
  Segmenter,
  TARGET_RATE,
  appendPhrase,
  draftOf,
  fixSeams,
  mapCaret,
  replaceDraft,
  cleanTranscript,
  clock,
  downsample,
  encodeWav,
  micErrorMessage,
  micLabel,
  rms,
} from "../app/lib/voice";
import { MAX_WAV_BYTES, readCapped, transcribeWav, wavSeconds, wordsFrom, WHISPER_MODEL } from "../app/lib/transcribe.server";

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
function talk(seg: Segmenter, ms: number, room = 0.002, voice = 0.05): Float32Array[] {
  const out: Float32Array[] = [];
  for (let i = 0; i < blocksFor(ms); i++) {
    const p = seg.push(tone(i % 5 === 4 ? room : voice));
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
    expect(seg.phrases).toBe(0);
  });

  it("doesn't mistake steady room noise for speech", () => {
    const seg = new Segmenter();
    // A noisy room (fan) just above the absolute threshold: the floor adapts, so at most one phrase goes out...
    expect(feed(seg, 0.009, 5000).length).toBeLessThanOrEqual(1);
    // ...and then nothing more.
    expect(feed(seg, 0.009, 4000)).toEqual([]);
    // Real speech, well above the room, is still picked up.
    talk(seg, 1200, 0.009, 0.08);
    expect(feed(seg, 0.009, 900)).toHaveLength(1);
  });

  it("isn't deafened by a talker's own voice in a noisy room", () => {
    const seg = new Segmenter();
    feed(seg, 0.012, 6000); // a loud fan for six seconds
    // Quiet laptop speech at 0.03, over the same fan, is still heard.
    expect(talk(seg, 1500, 0.012, 0.03).length + feed(seg, 0.012, 900).length).toBeGreaterThan(0);
  });

  it("doesn't let a breath between sentences hold back the phrase", () => {
    const seg = new Segmenter();
    talk(seg, 1500);
    feed(seg, 0.001, 400);
    feed(seg, 0.05, 40); // one loud block: a breath or a click
    expect(feed(seg, 0.001, 400)).toHaveLength(1);
  });

  it("splits long talk at a short dip between words", () => {
    const seg = new Segmenter({ softMaxMs: 3000 });
    talk(seg, 3200);
    expect(feed(seg, 0.001, 240)).toHaveLength(1);
  });

  it("ignores a click as the mic opens", () => {
    const seg = new Segmenter();
    feed(seg, 0.5, 120);
    expect(seg.peak).toBe(0);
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
  it("upsamples an 8 kHz headset without gaps", () => {
    const out = downsample(new Float32Array(800).fill(0.5), 8000);
    expect(out.length).toBe(1600);
    expect(Math.min(...out)).toBeCloseTo(0.5);
  });
  it("measures loudness", () => {
    expect(rms(new Float32Array(10))).toBe(0);
    expect(rms(tone(0.1))).toBeCloseTo(0.1, 2);
  });
  it("writes a WAV file the server accepts", () => {
    const wav = new Uint8Array(encodeWav(new Float32Array([0, 1, -1, 0.5])));
    expect(wav.length).toBe(44 + 8);
    expect(wavSeconds(wav)).toBeCloseTo(4 / 16000);
    const v = new DataView(wav.buffer);
    expect(v.getUint32(24, true)).toBe(16_000);
    expect(v.getInt16(46, true)).toBe(32767);
    expect(v.getInt16(48, true)).toBe(-32768);
    expect(wavSeconds(new TextEncoder().encode("x".repeat(100)))).toBeNull();
  });
});

describe("cleanTranscript", () => {
  it("keeps real words, including short ones people really say", () => {
    expect(cleanTranscript(" My kid's school has one counselor. ")).toBe("My kid's school has one counselor.");
    for (const t of ["Thank you.", "Okay.", "So.", "911.", "Thanks."]) expect(cleanTranscript(t)).toBe(t);
  });
  it("drops subtitle lines Whisper invents in silence", () => {
    for (const t of [" you", "Thanks for watching!", "[BLANK_AUDIO]", "(upbeat music)", "(upbeat music) (applause)", "Subtitles by the Amara.org community", ""]) {
      expect(cleanTranscript(t)).toBe("");
    }
  });
  it("strips sound tags inside a phrase", () => {
    expect(cleanTranscript("[Music] We need more nurses")).toBe("We need more nurses");
    expect(cleanTranscript("(sighs) We need more funding")).toBe("We need more funding");
    expect(cleanTranscript("Fund the program (the one in Ohio)")).toBe("Fund the program (the one in Ohio)");
  });
});

describe("small helpers", () => {
  it("appends phrases with one space", () => {
    expect(appendPhrase("", "Hello.")).toBe("Hello.");
    expect(appendPhrase("Hello.", "Second.")).toBe("Hello. Second.");
    expect(appendPhrase("Hello. ", "Second.")).toBe("Hello. Second.");
    expect(appendPhrase("Hello.", "")).toBe("Hello.");
  });
  it("drops a phrase-ending period when the next phrase carries the sentence on", () => {
    expect(appendPhrase("We need you to vote against.", "the cuts to Medicaid.")).toBe("We need you to vote against the cuts to Medicaid.");
    expect(appendPhrase("Our roads are falling apart.", "Please fund the bill.")).toBe("Our roads are falling apart. Please fund the bill.");
    expect(appendPhrase("I live in the U.S.", "and work here.")).toBe("I live in the U.S. and work here.");
  });
  it("swaps a draft stretch for its tidy version, unless the person edited it", () => {
    const draft = draftOf(["My son's school has one counselor.", "For 600 students."]);
    expect(draft).toBe("My son's school has one counselor. For 600 students.");
    const notes = `I'm a parent. ${draft}`;
    expect(replaceDraft(notes, draft, "My son's school has one counselor for 600 students.")).toBe(
      "I'm a parent. My son's school has one counselor for 600 students.",
    );
    expect(replaceDraft("I'm a parent. My son's school has two counselors.", draft, "x")).toBe("I'm a parent. My son's school has two counselors.");
    expect(draftOf(["We need you to vote against.", "the cuts."])).toBe("We need you to vote against the cuts.");
  });
  it("only touches the text before a phrase from the same recording, and only on its own line", () => {
    expect(appendPhrase("I typed this myself.", "and then spoke.", false)).toBe("I typed this myself. and then spoke.");
    expect(appendPhrase("First line.\n", "and more.")).toBe("First line.\nand more.");
    expect(appendPhrase("Hello. \t", "and more.")).toBe("Hello \tand more.");
  });
  it("replaces a draft only at the very end of the box, at a word boundary", () => {
    expect(replaceDraft("Hi. Ends here.", "Ends here.", "Ends here!")).toBe("Hi. Ends here!");
    expect(replaceDraft("Hi. Ends here.  \n", "Ends here.", "Ends here!")).toBe("Hi. Ends here!  \n");
    // Typed after the draft: left alone.
    expect(replaceDraft("Ends here. More typing", "Ends here.", "x")).toBe("Ends here. More typing");
    // An earlier copy of the same words is never the one replaced.
    expect(replaceDraft("Yes. No. Yes.", "Yes.", "Yes!")).toBe("Yes. No. Yes!");
    // Mid-word: "dogs." doesn't end with the draft "gs." at a boundary.
    expect(replaceDraft("I like dogs.", "gs.", "x")).toBe("I like dogs.");
  });
  it("fixes the seams between phrases from the whole recording, without changing words", () => {
    const phrases = ["My son's school has one counselor.", "For 600 students.", "We need more help."];
    const whole = "My son's school has one counselor for 600 students. We need more help.";
    expect(fixSeams(phrases, whole)).toBe("My son's school has one counselor for 600 students. We need more help.");
    // A comma at the seam comes across too.
    expect(fixSeams(["When I got home.", "The water was brown."], "When I got home, the water was brown.")).toBe("When I got home, the water was brown.");
    // "I" keeps its capital.
    expect(fixSeams(["Every morning.", "I check the news."], "Every morning I check the news.")).toBe("Every morning I check the news.");
    // A proper name keeps its capital when the whole version has it.
    expect(fixSeams(["We wrote to.", "Senator Padilla."], "We wrote to Senator Padilla.")).toBe("We wrote to Senator Padilla.");
    // The person's words win: a different word in the whole version doesn't come across.
    expect(fixSeams(["It costs 20 dollars.", "Every month."], "It costs twenty dollars every month.")).toBe("It costs 20 dollars every month.");
    // Seams the whole version can't be lined up with stay as they were.
    expect(fixSeams(["Hello there.", "General store."], "Something else entirely.")).toBe("Hello there. General store.");
    // The whole version ends a sentence there too: unchanged.
    expect(fixSeams(["Fund schools.", "Thank you."], "Fund schools. Thank you.")).toBe("Fund schools. Thank you.");
    // Questions and abbreviations stay.
    expect(fixSeams(["Why?", "Because."], "Why because.")).toBe("Why? Because.");
    expect(fixSeams(["I live in the U.S.", "And work."], "I live in the U.S. and work.")).toBe("I live in the U.S. And work.");
    // Empty phrases are skipped; one phrase is returned as it is.
    expect(fixSeams(["One.", "", "two."], "One two.")).toBe("One two.");
    expect(fixSeams(["Only one."], "Only one")).toBe("Only one.");
    // Matches the draft when nothing needs fixing.
    expect(fixSeams(["A b.", "C d."], "")).toBe(draftOf(["A b.", "C d."]));
  });
  it("keeps the cursor on the same words when dictation changes the box", () => {
    // A period dropped before a new phrase: an end cursor stays at the end of the old words.
    const prev = "We need you to vote against.";
    const next = "We need you to vote against the cuts.";
    expect(mapCaret(prev, next, 5)).toBe(5);
    expect(next.slice(0, mapCaret(prev, next, prev.length))).toMatch(/against $|against$/);
    // Seams fixed after the cursor don't move it; "600" stays selected.
    const a = "My son's school has one counselor. For 600 students. And no nurse.";
    const b = "My son's school has one counselor for 600 students and no nurse.";
    const from = a.indexOf("600");
    expect(b.slice(mapCaret(a, b, from), mapCaret(a, b, from + 3))).toBe("600");
  });
  it("keeps typed blank lines when dictating into them, and a confirmed break before a lower-case word", () => {
    expect(appendPhrase("\n\n  ", "Hello there.", false)).toBe("\n\n  Hello there.");
    expect(fixSeams(["We finished.", "iPhones kept ringing."], "We finished. iPhones kept ringing.")).toBe("We finished. iPhones kept ringing.");
  });
  it("leaves seams alone when the whole version is unclear (found in review and on real Whisper)", () => {
    // Real Whisper: the whole stretch came back unpunctuated. It must not remove a real period.
    const insulin = ["The thing that worries me most is", "how expensive insulin has become.", "I pay $400 a month."];
    expect(fixSeams(insulin, "thing that worries me most is how expensive insulin has become i pay 400 a month")).toBe(draftOf(insulin));
    // A confirmed sentence break keeps its period, and gets its capital back.
    expect(fixSeams(["Vote now.", "please listen."], "Vote now. Please listen.")).toBe("Vote now. Please listen.");
    // Colons, semicolons and dashes in the whole version don't turn into run-ons.
    expect(fixSeams(["One thing is clear.", "We need help."], "One thing is clear: we need help.")).toBe("One thing is clear. We need help.");
    expect(fixSeams(["I called twice.", "Nobody answered."], "I called twice; nobody answered.")).toBe("I called twice. Nobody answered.");
    expect(fixSeams(["I don't know.", "We tried."], "I don't know — we tried.")).toBe("I don't know. We tried.");
    // Two seams with the same words can't borrow from one match.
    const twice = ["We need help.", "Please listen.", "I can help.", "Please call."];
    expect(fixSeams(twice, "We need it. Please listen. I can help, please call.")).toBe("We need help. Please listen. I can help, please call.");
    // "A" is lower-cased mid-sentence like any other word.
    expect(fixSeams(["My son's school needs.", "A full-time nurse."], "My son's school needs a full-time nurse.")).toBe("My son's school needs a full-time nurse.");
    // A trailing "..." is dropped when the sentence runs on.
    expect(fixSeams(["I'm writing because...", "The clinic is closing."], "I'm writing because the clinic is closing.")).toBe("I'm writing because the clinic is closing.");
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

describe("wavSeconds", () => {
  it("accepts exactly the page's format and reports its length", () => {
    expect(wavSeconds(new Uint8Array(encodeWav(new Float32Array(16_000 * 3))))).toBe(3);
  });
  it("rejects other rates, stereo, compressed audio and long or empty files", () => {
    const wav = () => new Uint8Array(encodeWav(new Float32Array(1600)));
    const at = (bytes: Uint8Array) => new DataView(bytes.buffer);
    const rate = wav();
    at(rate).setUint32(24, 48_000, true);
    const stereo = wav();
    at(stereo).setUint16(22, 2, true);
    const compressed = wav();
    at(compressed).setUint16(20, 85, true); // MP3 in a WAV wrapper
    const lying = wav();
    at(lying).setUint32(40, 10_000_000, true);
    for (const b of [rate, stereo, compressed, lying, new Uint8Array(encodeWav(new Float32Array(0))), new Uint8Array(encodeWav(new Float32Array(16_000 * 31)))]) {
      expect(wavSeconds(b)).toBeNull();
    }
  });
});

describe("wordsFrom", () => {
  it("joins the segments Whisper is confident are speech", () => {
    expect(
      wordsFrom({
        text: "We need nurses. Thank you.",
        segments: [
          { text: " We need nurses.", no_speech_prob: 0.01, avg_logprob: -0.2 },
          { text: " Thank you.", no_speech_prob: 0.8, avg_logprob: -1.1 },
        ],
      }),
    ).toBe("We need nurses.");
  });
  it("is empty when voice-activity filtering found nothing", () => {
    expect(wordsFrom({ text: "Thank you.", transcription_info: { duration_after_vad: 0 } })).toBe("");
    expect(wordsFrom(null)).toBe("");
  });
  it("falls back to the text when there are no segments", () => {
    expect(wordsFrom({ text: " Hello there. " })).toBe("Hello there.");
  });
});

describe("readCapped", () => {
  it("stops reading a body as soon as it is too big", async () => {
    const big = new Request("https://x/", { method: "POST", body: new Uint8Array(MAX_WAV_BYTES + 1) });
    expect(await readCapped(big, MAX_WAV_BYTES)).toBeNull();
    const ok = new Request("https://x/", { method: "POST", body: new Uint8Array(100) });
    expect((await readCapped(ok, MAX_WAV_BYTES))?.length).toBe(100);
  });
});

describe("transcribeWav", () => {
  const wav = new Uint8Array(encodeWav(new Float32Array(1600)));
  it("sends base64 WAV to Whisper in English with voice-activity filtering", async () => {
    const run = vi.fn(async () => ({ text: " Hello there.", segments: [{ text: " Hello there.", no_speech_prob: 0.01, avg_logprob: -0.3 }] }));
    expect(await transcribeWav(wav, { ai: { run } })).toBe("Hello there.");
    const [model, input] = run.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(model).toBe(WHISPER_MODEL);
    expect(input.language).toBe("en");
    expect(input.vad_filter).toBe(true);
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
