import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEAD_MIC_LEVEL,
  MAX_RECORDING_MS,
  Segmenter,
  clock,
  cleanTranscript,
  downsample,
  encodeWav,
  micErrorMessage,
  micLabel,
  rms,
} from "~/lib/voice";

const MIC_KEY = "dio.mic";

interface Mic {
  id: string;
  label: string;
}

type Phase = "idle" | "starting" | "recording" | "finishing";

/** Everything that lives for one recording. Kept in a ref: audio callbacks run outside React. */
interface Session {
  stream: MediaStream | null;
  ctx: AudioContext | null;
  node: AudioWorkletNode | null;
  segmenter: Segmenter;
  queue: Promise<void>;
  inFlight: number;
  words: number;
  failed: string | null;
  serverOff: boolean;
  startedAt: number;
  micName: string;
  level: number;
  timer: number | null;
  raf: number | null;
}

function supported(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof AudioContext !== "undefined" &&
    typeof AudioWorkletNode !== "undefined"
  );
}

/** -60 dB (quiet room) to -12 dB (talking close) mapped onto 0..1 for the meter. */
function meterFill(level: number): number {
  if (level <= 0) return 0;
  const db = 20 * Math.log10(level);
  return Math.max(0, Math.min(1, (db + 60) / 48));
}

/**
 * Voice notes. Records from the microphone the person picked, shows a level meter,
 * and sends each spoken phrase (cut at natural pauses) to /api/transcribe, so the
 * words land in the notes box a sentence at a time. Says plainly when nothing was heard.
 */
export function VoiceNote({ onText }: { onText: (t: string) => void }) {
  const [canRecord, setCanRecord] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [pending, setPending] = useState(0);
  const [mics, setMics] = useState<Mic[]>([]);
  const [micId, setMicId] = useState("");
  const [activeMic, setActiveMic] = useState("");
  const [warning, setWarning] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [serverOff, setServerOff] = useState(false);
  const session = useRef<Session | null>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const listMics = useCallback(async () => {
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const inputs = all.filter((d) => d.kind === "audioinput" && d.deviceId);
    // Before permission, browsers hide names; a picker of blanks would be useless.
    if (!inputs.some((d) => d.label)) return;
    setMics(inputs.map((d, i) => ({ id: d.deviceId, label: micLabel(d.label, i) })));
  }, []);

  useEffect(() => {
    if (!supported()) return;
    setCanRecord(true);
    try {
      setMicId(localStorage.getItem(MIC_KEY) ?? "");
    } catch {
      // Storage blocked: the browser's default mic is used.
    }
    // If the site already has mic permission, show the picker straight away.
    navigator.permissions
      ?.query({ name: "microphone" as PermissionName })
      .then((p) => {
        if (p.state === "granted") void listMics();
      })
      .catch(() => {});
    const onChange = () => void listMics();
    navigator.mediaDevices.addEventListener?.("devicechange", onChange);
    return () => {
      navigator.mediaDevices.removeEventListener?.("devicechange", onChange);
      teardown(session.current);
      session.current = null;
    };
  }, [listMics]);

  function teardown(s: Session | null) {
    if (!s) return;
    if (s.timer !== null) clearInterval(s.timer);
    if (s.raf !== null) cancelAnimationFrame(s.raf);
    s.timer = s.raf = null;
    if (s.node) s.node.port.onmessage = null;
    s.node?.disconnect();
    s.stream?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    void s.ctx?.close().catch(() => {});
    s.node = null;
    s.stream = null;
    s.ctx = null;
  }

  function send(s: Session, samples: Float32Array) {
    const wav = encodeWav(samples);
    s.inFlight++;
    setPending(s.inFlight);
    s.queue = s.queue.then(async () => {
      try {
        if (s.serverOff) return;
        const res = await fetch("/api/transcribe", { method: "POST", headers: { "content-type": "audio/wav" }, body: wav });
        const out = (await res.json().catch(() => ({}))) as { text?: string; error?: string; enabled?: boolean };
        if (out.enabled === false) {
          s.serverOff = true;
          s.failed = out.error ?? "Voice notes aren't available right now. You can type instead.";
          if (session.current === s && s.node) stop();
          return;
        }
        if (!res.ok || typeof out.text !== "string") {
          s.failed = out.error ?? "We couldn't turn part of that into text. Try again, or type instead.";
          return;
        }
        const text = cleanTranscript(out.text);
        if (text) {
          s.words += text.split(/\s+/).length;
          onTextRef.current(text);
        }
      } catch {
        s.failed = "We couldn't reach our server to turn that into text. Check your connection and try again.";
      } finally {
        s.inFlight--;
        if (session.current === s) setPending(s.inFlight);
      }
    });
  }

  async function openMic(s: Session, wanted: string) {
    const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: wanted ? { ...base, deviceId: { exact: wanted } } : base });
    } catch (e) {
      // The saved mic was unplugged: fall back to the default one and forget it.
      if (wanted && (e as Error).name === "OverconstrainedError") {
        try {
          localStorage.removeItem(MIC_KEY);
        } catch {}
        setMicId("");
        stream = await navigator.mediaDevices.getUserMedia({ audio: base });
      } else throw e;
    }
    const ctx = s.ctx!;
    await ctx.resume();
    await ctx.audioWorklet.addModule("/voice-worklet.js");
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "voice-tap");
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(node);
    // Safari only runs nodes that lead to the speakers; the zero gain keeps it silent.
    node.connect(mute).connect(ctx.destination);
    const rate = ctx.sampleRate;
    node.port.onmessage = (ev: MessageEvent<Float32Array>) => {
      const level = rms(ev.data);
      s.level = level;
      const phrase = s.segmenter.push(downsample(ev.data, rate), level);
      if (phrase) send(s, phrase);
    };
    const track = stream.getAudioTracks()[0];
    s.stream = stream;
    s.node = node;
    s.micName = track?.label ? micLabel(track.label, 0) : "your microphone";
    setActiveMic(track?.getSettings().deviceId ?? "");
    if (track) {
      track.onended = () => {
        s.failed = `${s.micName} was disconnected. Anything said before that is in the box. Pick another microphone to keep going.`;
        stop();
      };
    }
    void listMics();
  }

  async function start() {
    setProblem(null);
    setWarning(null);
    setDone(null);
    setElapsed(0);
    // The AudioContext must be created during the tap, or iPhones keep it silent.
    const s: Session = {
      stream: null,
      ctx: new AudioContext(),
      node: null,
      segmenter: new Segmenter(),
      queue: Promise.resolve(),
      inFlight: 0,
      words: 0,
      failed: null,
      serverOff: false,
      startedAt: Date.now(),
      micName: "your microphone",
      level: 0,
      timer: null,
      raf: null,
    };
    session.current = s;
    setPhase("starting");
    try {
      await openMic(s, micId);
    } catch (e) {
      teardown(s);
      if (session.current === s) session.current = null;
      setPhase("idle");
      setProblem(micErrorMessage((e as Error)?.name ?? ""));
      return;
    }
    if (session.current !== s) return teardown(s);
    beginTicking(s);
  }

  /** Meter, timer and live warnings while a mic is open. */
  function beginTicking(s: Session) {
    s.startedAt = Date.now();
    setElapsed(0);
    setPhase("recording");
    const draw = () => {
      if (meter.current) meter.current.style.transform = `scaleX(${meterFill(s.level)})`;
      s.raf = requestAnimationFrame(draw);
    };
    s.raf = requestAnimationFrame(draw);
    s.timer = window.setInterval(() => {
      const ms = Date.now() - s.startedAt;
      setElapsed(ms);
      const { peak, speechHeard } = s.segmenter;
      if (ms > 2500 && peak < DEAD_MIC_LEVEL) {
        setWarning(`No sound is coming from ${s.micName}. It may be muted or the wrong microphone.`);
      } else if (ms > 6000 && speechHeard === 0) {
        setWarning(`We can hear ${s.micName}, but not your voice yet. Speak up, move closer, or pick another microphone.`);
      } else setWarning(null);
      if (ms >= MAX_RECORDING_MS) stop("That's the 3-minute limit for one voice note. Your words are in the box; tap the microphone to keep going.");
    }, 250);
  }

  function stop(note?: string) {
    const s = session.current;
    if (!s || !s.ctx) return;
    if (!s.node) {
      // Stopped before the mic opened (a quick second tap): cancel quietly.
      teardown(s);
      session.current = null;
      setPhase("idle");
      return;
    }
    const phrase = s.segmenter.flush();
    if (phrase) send(s, phrase);
    const { peak, speechHeard } = s.segmenter;
    const name = s.micName;
    teardown(s);
    setWarning(null);
    setPhase("finishing");
    void s.queue.then(() => {
      if (session.current !== s) return;
      session.current = null;
      setPhase("idle");
      setPending(0);
      if (s.serverOff) setServerOff(true);
      if (s.failed) setProblem(s.failed);
      else if (peak < DEAD_MIC_LEVEL) setProblem(`No sound came from ${name}. It may be muted or the wrong microphone. Pick another one, or check your computer's sound settings.`);
      else if (speechHeard === 0) setProblem(`We didn't hear any speech from ${name}. Try again a little closer, or pick another microphone.`);
      else if (s.words === 0) setProblem("We heard you, but couldn't make out the words. Try again a little closer to the microphone.");
      else setDone(note ?? `Added ${s.words} ${s.words === 1 ? "word" : "words"} to your notes. Edit them as you like.`);
    });
  }

  function chooseMic(id: string) {
    setMicId(id);
    try {
      if (id) localStorage.setItem(MIC_KEY, id);
      else localStorage.removeItem(MIC_KEY);
    } catch {}
    setProblem(null);
    setWarning(null);
    // Switch mid-recording: keep what was said, listen on the new mic.
    const s = session.current;
    if (s && phase === "recording") {
      const phrase = s.segmenter.flush();
      if (phrase) send(s, phrase);
      teardown(s);
      s.ctx = new AudioContext();
      s.segmenter = new Segmenter();
      setPhase("starting");
      openMic(s, id)
        .then(() => {
          if (session.current === s) beginTicking(s);
          else teardown(s);
        })
        .catch((e) => {
          teardown(s);
          session.current = null;
          setPhase("idle");
          setProblem(micErrorMessage((e as Error)?.name ?? ""));
        });
    }
  }

  if (!canRecord) return null;
  if (serverOff) {
    return problem ? (
      <p role="alert" className="basis-full text-[13px] leading-snug text-[#A3201A]">
        {problem}
      </p>
    ) : null;
  }
  const on = phase === "recording" || phase === "starting";
  const chosen = mics.find((m) => m.id === (activeMic || micId));
  const showPicker = mics.length > 1;

  return (
    <>
      <button
        type="button"
        aria-label={on ? "Stop voice note" : "Record a voice note"}
        title={on ? "Stop" : "Speak instead of typing"}
        aria-pressed={on}
        disabled={phase === "finishing"}
        onClick={() => (on ? stop() : void start())}
        className={`inline-flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-[6px] border disabled:cursor-wait disabled:opacity-60 ${
          on ? "border-[#C8340F] bg-[#C8340F]" : "border-field bg-white hover:border-ink"
        }`}
      >
        {on ? (
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="2" y="2" width="12" height="12" rx="2" fill="#fff" />
          </svg>
        ) : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#2B2B2E" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
          </svg>
        )}
      </button>
      {/* basis-full puts the status on its own line under the notes box (the parent row wraps). */}
      <div className="flex basis-full flex-col gap-2 text-[13px] leading-snug">
        {on && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[6px] border border-line bg-sand px-3 py-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#A3201A]">
              <span className="size-2 animate-pulse rounded-full bg-[#C8340F]" aria-hidden="true" />
              {phase === "starting" ? "Starting…" : <>Recording <span className="tabular-nums">{clock(elapsed)}</span></>}
            </span>
            <span className="h-2 w-24 overflow-hidden rounded-full bg-sand-2" role="presentation" title="Microphone level">
              <span ref={meter} className="block h-full w-full origin-left rounded-full bg-[#1F6B3A] transition-transform duration-75" style={{ transform: "scaleX(0)" }} />
            </span>
            <span className="text-muted" aria-live="polite">
              {pending > 0 ? "Writing down what you said…" : "Speak naturally. Your words appear in the box after each pause."}
            </span>
          </div>
        )}
        {phase === "finishing" && (
          <p aria-live="polite" className="text-muted">
            Writing down the last bit…
          </p>
        )}
        {warning && on && (
          <p role="status" className="font-medium text-[#8A4B00]">
            {warning}
          </p>
        )}
        {problem && (
          <p role="alert" className="text-[#A3201A]">
            {problem}
          </p>
        )}
        {done && !problem && phase === "idle" && (
          <p role="status" className="text-muted">
            {done}
          </p>
        )}
        {showPicker && (
          <label className="flex flex-wrap items-center gap-2 text-muted">
            Microphone
            <select
              value={chosen?.id ?? ""}
              onChange={(e) => chooseMic(e.target.value)}
              disabled={phase === "finishing" || phase === "starting"}
              className="max-w-full min-w-0 rounded-[6px] border border-field bg-white px-2 py-1.5 text-[13px] text-ink"
            >
              {!chosen && <option value="">Browser default</option>}
              {mics.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </>
  );
}
