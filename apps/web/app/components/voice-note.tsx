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
/** A phrase that takes longer than this to come back is given up on. */
const REQUEST_TIMEOUT_MS = 20_000;

interface Mic {
  id: string;
  label: string;
}

type Phase = "idle" | "starting" | "recording" | "finishing";

/** One open microphone: replaced when the person switches mics mid-recording. */
interface Audio {
  stream: MediaStream | null;
  ctx: AudioContext;
  // Kept so the browser can't garbage-collect them mid-recording (a WebKit bug).
  source: MediaStreamAudioSourceNode | null;
  node: AudioWorkletNode | null;
  mute: GainNode | null;
  onFlushed: (() => void) | null;
}

/** Everything that lives for one recording. Kept in a ref: audio callbacks run outside React. */
interface Session {
  audio: Audio | null;
  segmenter: Segmenter;
  /** Results are handed to the notes box in the order the phrases were spoken. */
  delivered: Promise<void>;
  requests: Set<AbortController>;
  inFlight: number;
  phrases: number;
  words: number;
  failed: string | null;
  /** The server said stop (expired page, rate limit, voice notes off): send nothing more. */
  terminal: boolean;
  serverOff: boolean;
  /** Stop was pressed (or recording failed): no more audio. */
  ended: boolean;
  /** The component went away: drop everything, including late words. */
  abandoned: boolean;
  switching: boolean;
  startedAt: number;
  micOpenedAt: number;
  micName: string;
  level: number;
  speaking: boolean;
  peak: number;
  heardVoice: boolean;
  lastBlockAt: number;
  lastSoundAt: number;
  timer: number | null;
  raf: number | null;
}

function supported(): boolean {
  return (
    typeof window !== "undefined" &&
    micAllowedHere() &&
    window.isSecureContext &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof AudioContext !== "undefined" &&
    typeof AudioWorkletNode !== "undefined"
  );
}

/** False inside another site's frame that didn't allow the microphone (iframe allow="microphone"). */
function micAllowedHere(): boolean {
  const policy = (document as { permissionsPolicy?: { allowsFeature(f: string): boolean }; featurePolicy?: { allowsFeature(f: string): boolean } });
  const p = policy.permissionsPolicy ?? policy.featurePolicy;
  return !p?.allowsFeature || p.allowsFeature("microphone");
}

/** -60 dB (quiet room) to -12 dB (talking close) mapped onto 0..1 for the meter. */
function meterFill(level: number): number {
  if (level <= 0) return 0;
  const db = 20 * Math.log10(level);
  return Math.max(0, Math.min(1, (db + 60) / 48));
}

class Cancelled extends Error {}

function closeAudio(a: Audio | null) {
  if (!a) return;
  if (a.node) a.node.port.onmessage = null;
  a.source?.disconnect();
  a.node?.disconnect();
  a.mute?.disconnect();
  a.stream?.getTracks().forEach((t) => {
    t.onended = null;
    t.stop();
  });
  a.ctx.onstatechange = null;
  void a.ctx.close().catch(() => {});
  a.onFlushed?.();
}

/**
 * Voice notes. Records from the microphone the person picked, shows a level meter,
 * and sends each spoken phrase (cut at natural pauses) to /api/transcribe, so the
 * words land in the notes box a sentence at a time. Says plainly when nothing was heard.
 */
export function VoiceNote({
  onText,
  addressToken,
  onBusyChange,
}: {
  onText: (t: string) => void;
  /** The write page's signed address token: /api/transcribe only serves the write page. */
  addressToken: string;
  /** True from the tap until the last words are in the box. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const [canRecord, setCanRecord] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [pending, setPending] = useState(0);
  const [mics, setMics] = useState<Mic[]>([]);
  const [micId, setMicId] = useState("");
  const [micName, setMicName] = useState("");
  const [switching, setSwitching] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [serverOff, setServerOff] = useState(false);
  const session = useRef<Session | null>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const micCount = useRef(0);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;
  const onBusyRef = useRef(onBusyChange);
  onBusyRef.current = onBusyChange;
  const tokenRef = useRef(addressToken);
  tokenRef.current = addressToken;

  useEffect(() => {
    onBusyRef.current?.(phase !== "idle");
  }, [phase]);

  const listMics = useCallback(async () => {
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    // Chrome lists the default mic twice ("Default - X" and "X"); the picker has its own default entry.
    const inputs = all.filter((d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications");
    // Before permission, browsers hide names; a picker of blanks would be useless.
    if (!inputs.some((d) => d.label)) return;
    micCount.current = inputs.length;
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
      const s = session.current;
      if (s) {
        s.abandoned = s.ended = true;
        stopTicking(s);
        s.requests.forEach((c) => c.abort());
        closeAudio(s.audio);
        s.audio = null;
      }
      session.current = null;
    };
  }, [listMics]);

  function stopTicking(s: Session) {
    if (s.timer !== null) clearInterval(s.timer);
    if (s.raf !== null) cancelAnimationFrame(s.raf);
    s.timer = s.raf = null;
  }

  /** Waits for the worklet to hand over the audio it's still holding (at most a moment). */
  function flushAudio(a: Audio | null): Promise<void> {
    if (!a?.node) return Promise.resolve();
    const node = a.node;
    return new Promise((resolve) => {
      const t = setTimeout(finish, 300);
      function finish() {
        clearTimeout(t);
        a!.onFlushed = null;
        resolve();
      }
      a.onFlushed = finish;
      node.port.postMessage("flush");
    });
  }

  function send(s: Session, samples: Float32Array) {
    if (s.terminal || s.abandoned) return;
    s.phrases++;
    s.inFlight++;
    setPending(s.inFlight);
    const controller = new AbortController();
    s.requests.add(controller);
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
    // Upload now (phrases overlap), but hand words over in the order they were spoken.
    const reply = fetch("/api/transcribe", {
      method: "POST",
      headers: { "content-type": "audio/wav", "X-Address-Token": tokenRef.current },
      body: encodeWav(samples),
      signal: controller.signal,
    })
      .then(async (res) => ({ res, out: (await res.json().catch(() => ({}))) as { text?: string; error?: string; enabled?: boolean; stop?: boolean } }))
      .catch(() => null)
      .finally(() => {
        clearTimeout(timeout);
        s.requests.delete(controller);
      });
    s.delivered = s.delivered.then(async () => {
      const r = await reply;
      s.inFlight--;
      if (session.current === s) setPending(s.inFlight);
      if (s.abandoned || s.terminal) return;
      if (!r) {
        s.failed = timedOut
          ? "Turning your voice into text took too long, so part of it is missing. Try again, or type instead."
          : "We couldn't reach our server to turn that into text. Check your connection and try again.";
        if (session.current === s && !s.ended) setWarning(s.failed);
        return;
      }
      const { res, out } = r;
      if (out.enabled === false || out.stop) {
        s.terminal = true;
        s.serverOff = out.enabled === false;
        s.failed = out.error ?? "Voice notes aren't available right now. You can type instead.";
        // Not awaited: stop() waits for this very chain to finish.
        if (session.current === s && !s.ended) void stop();
        return;
      }
      if (!res.ok || typeof out.text !== "string") {
        s.failed = out.error ?? "We couldn't turn part of that into text. Try again, or type instead.";
        if (session.current === s && !s.ended) setWarning(s.failed);
        return;
      }
      const text = cleanTranscript(out.text);
      if (text) {
        s.words += text.split(/\s+/).length;
        onTextRef.current(text);
      }
    });
  }

  /** Opens a mic into session `s`. Throws Cancelled if the person stopped meanwhile. */
  async function openAudio(s: Session, wanted: string, ctx: AudioContext) {
    const a: Audio = { stream: null, ctx, source: null, node: null, mute: null, onFlushed: null };
    // Registered before any wait, so stopping or leaving always closes it.
    s.audio = a;
    const gone = () => s.ended || s.audio !== a;
    const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: wanted ? { ...base, deviceId: { exact: wanted } } : base });
    } catch (e) {
      // The saved mic was unplugged: fall back to the default one and forget it.
      if (wanted && (e as Error).name === "OverconstrainedError" && !gone()) {
        try {
          localStorage.removeItem(MIC_KEY);
        } catch {}
        setMicId("");
        stream = await navigator.mediaDevices.getUserMedia({ audio: base });
      } else throw e;
    }
    a.stream = stream;
    if (gone()) {
      closeAudio(a);
      throw new Cancelled();
    }
    void listMics();
    await ctx.resume().catch(() => {});
    await ctx.audioWorklet.addModule("/voice-worklet.js");
    if (gone()) {
      closeAudio(a);
      throw new Cancelled();
    }
    a.source = ctx.createMediaStreamSource(stream);
    a.node = new AudioWorkletNode(ctx, "voice-tap");
    a.mute = ctx.createGain();
    a.mute.gain.value = 0;
    a.source.connect(a.node);
    // Safari only runs nodes that lead to the speakers; the zero gain keeps it silent.
    a.node.connect(a.mute).connect(ctx.destination);
    const rate = ctx.sampleRate;
    a.node.port.onmessage = (ev: MessageEvent<Float32Array | string>) => {
      if (ev.data === "flushed") return a.onFlushed?.();
      if (typeof ev.data === "string") return;
      const level = rms(ev.data);
      const now = Date.now();
      s.level = level;
      s.lastBlockAt = now;
      if (level >= DEAD_MIC_LEVEL) s.lastSoundAt = now;
      s.peak = Math.max(s.peak, level);
      const phrase = s.segmenter.push(downsample(ev.data, rate), level);
      s.speaking = s.segmenter.speaking;
      if (s.speaking) s.heardVoice = true;
      if (phrase) send(s, phrase);
    };
    // iPhones pause audio for calls, Siri or a notification; try to pick up again.
    ctx.onstatechange = () => {
      if (ctx.state !== "running" && ctx.state !== "closed" && !s.ended) void ctx.resume().catch(() => {});
    };
    const track = stream.getAudioTracks()[0];
    s.micName = track?.label ? micLabel(track.label, 0) : "your microphone";
    setMicName(s.micName);
    if (track) {
      track.onended = () => {
        if (s.ended || s.audio !== a) return;
        s.failed = `${s.micName} stopped. ${micCount.current > 1 ? "Pick another microphone, or tap" : "Tap"} the microphone to keep going.`;
        void stop();
      };
    }
    s.lastBlockAt = s.lastSoundAt = s.micOpenedAt = Date.now();
  }

  async function start() {
    if (session.current) return;
    setProblem(null);
    setWarning(null);
    setDone(null);
    setElapsed(0);
    // The AudioContext must be created (and resumed) during the tap, or iPhones keep it silent.
    const ctx = new AudioContext();
    void ctx.resume().catch(() => {});
    const now = Date.now();
    const s: Session = {
      audio: null,
      segmenter: new Segmenter(),
      delivered: Promise.resolve(),
      requests: new Set(),
      inFlight: 0,
      phrases: 0,
      words: 0,
      failed: null,
      terminal: false,
      serverOff: false,
      ended: false,
      abandoned: false,
      switching: false,
      startedAt: now,
      micOpenedAt: now,
      micName: "your microphone",
      level: 0,
      speaking: false,
      peak: 0,
      heardVoice: false,
      lastBlockAt: now,
      lastSoundAt: now,
      timer: null,
      raf: null,
    };
    session.current = s;
    setPhase("starting");
    try {
      await openAudio(s, micId, ctx);
    } catch (e) {
      if (e instanceof Cancelled || session.current !== s) return;
      closeAudio(s.audio);
      s.audio = null;
      session.current = null;
      setPhase("idle");
      setProblem(micErrorMessage((e as Error)?.name ?? ""));
      void listMics();
      return;
    }
    if (session.current !== s || s.ended) return;
    s.startedAt = Date.now();
    setPhase("recording");
    beginTicking(s);
  }

  /** Meter, timer, live warnings and stall checks while recording. */
  function beginTicking(s: Session) {
    const draw = () => {
      if (Date.now() - s.lastBlockAt > 200) s.level *= 0.85;
      const el = meter.current;
      if (el) {
        el.style.transform = `scaleX(${meterFill(s.level)})`;
        el.style.backgroundColor = s.speaking ? "#1F6B3A" : "#9A9AA2";
      }
      s.raf = requestAnimationFrame(draw);
    };
    s.raf = requestAnimationFrame(draw);
    s.timer = window.setInterval(() => {
      if (s.ended) return;
      const now = Date.now();
      const ms = now - s.startedAt;
      setElapsed(ms);
      if (ms >= MAX_RECORDING_MS) {
        void stop("That's the 3-minute limit for one voice note. Your words are in the box; tap the microphone to keep going.");
        return;
      }
      if (s.switching) return;
      const stalled = now - s.lastBlockAt;
      if (stalled > 1500) void s.audio?.ctx.resume().catch(() => {});
      if (stalled > 4000) {
        s.failed = "Recording stopped because your device paused the microphone (a call or another app may have taken it). Tap the microphone to keep going.";
        void stop();
        return;
      }
      if (now - s.lastSoundAt > 2500) {
        setWarning(`No sound is coming from ${s.micName}. It may be muted or the wrong microphone.${micCount.current > 1 ? " Pick another one below." : ""}`);
      } else if (now - s.micOpenedAt > 6000 && !s.heardVoice) {
        setWarning(`We can hear ${s.micName}, but not your voice yet. Speak up or move closer${micCount.current > 1 ? ", or pick another microphone" : ""}.`);
      } else if (!s.failed) setWarning(null);
    }, 250);
  }

  async function stop(note?: string) {
    const s = session.current;
    if (!s || s.ended) return;
    s.ended = true;
    stopTicking(s);
    setWarning(null);
    setSwitching(false);
    const a = s.audio;
    if (!a?.node && s.phrases === 0) {
      // Stopped before the mic opened (a quick second tap): cancel quietly.
      closeAudio(a);
      s.audio = null;
      session.current = null;
      setPhase("idle");
      if (s.failed) setProblem(s.failed);
      return;
    }
    setPhase("finishing");
    await flushAudio(a);
    const phrase = s.segmenter.flush();
    if (phrase) send(s, phrase);
    closeAudio(a);
    s.audio = null;
    await s.delivered;
    if (session.current !== s) return;
    session.current = null;
    setPhase("idle");
    setPending(0);
    if (s.serverOff) setServerOff(true);
    const name = s.micName;
    const more = micCount.current > 1;
    if (s.failed) setProblem(s.words ? `${s.failed} The words before that are in the box.` : s.failed);
    else if (s.peak < DEAD_MIC_LEVEL)
      setProblem(`No sound came from ${name}. It may be muted or the wrong microphone. ${more ? "Pick another one below, or check" : "Check"} your device's sound settings.`);
    else if (s.phrases === 0)
      setProblem(
        Date.now() - s.startedAt < 1500
          ? "That was too short to catch anything. Tap the microphone, say what's on your mind, then tap stop."
          : `We didn't hear any speech from ${name}. Try again a little closer${more ? ", or pick another microphone" : ""}.`,
      );
    else if (s.words === 0) setProblem("We heard you, but couldn't make out the words. Try again a little closer to the microphone.");
    else setDone(note ?? `Added ${s.words} ${s.words === 1 ? "word" : "words"} to your notes. Edit them as you like.`);
  }

  async function chooseMic(id: string) {
    setMicId(id);
    try {
      if (id) localStorage.setItem(MIC_KEY, id);
      else localStorage.removeItem(MIC_KEY);
    } catch {}
    setProblem(null);
    setWarning(null);
    // Switch mid-recording: keep what was said, then listen on the new mic.
    const s = session.current;
    if (!s || s.ended || phase !== "recording" || s.switching) return;
    s.switching = true;
    setSwitching(true);
    const ctx = new AudioContext();
    void ctx.resume().catch(() => {});
    const old = s.audio;
    await flushAudio(old);
    const phrase = s.segmenter.flush();
    if (phrase) send(s, phrase);
    closeAudio(old);
    s.segmenter = new Segmenter();
    s.level = 0;
    s.speaking = false;
    s.heardVoice = false;
    try {
      await openAudio(s, id, ctx);
    } catch (e) {
      if (e instanceof Cancelled || session.current !== s || s.ended) return;
      s.switching = false;
      setSwitching(false);
      s.failed = micErrorMessage((e as Error)?.name ?? "");
      void stop();
      return;
    }
    if (session.current !== s || s.ended) return;
    s.switching = false;
    setSwitching(false);
  }

  if (!canRecord) return null;
  if (serverOff) {
    return problem ? (
      <p role="alert" className="basis-full text-[13px] leading-snug text-[#A3201A]">
        {problem}
      </p>
    ) : null;
  }
  const live = phase === "recording" || phase === "starting";
  const showPicker = mics.length > 1;
  const chosen = mics.some((m) => m.id === micId) ? micId : "";

  return (
    <>
      <button
        type="button"
        aria-label={live ? "Stop voice note" : "Record a voice note"}
        aria-pressed={live}
        disabled={phase === "finishing"}
        onClick={() => (live ? void stop() : void start())}
        className={`inline-flex h-14 w-12 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[6px] border text-[11px] font-semibold disabled:cursor-wait disabled:opacity-60 ${
          live ? "border-[#C8340F] bg-[#C8340F] text-white" : "border-field bg-white text-ink hover:border-ink"
        }`}
      >
        {live ? (
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="2" y="2" width="12" height="12" rx="2" fill="#fff" />
          </svg>
        ) : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#2B2B2E" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
          </svg>
        )}
        <span aria-hidden="true">{live ? "Stop" : "Talk"}</span>
      </button>
      {/* basis-full puts the status on its own line under the notes box (the parent row wraps). */}
      <div className="flex basis-full flex-col gap-2 text-[13px] leading-snug">
        {phase === "starting" && (
          <p role="status" className="rounded-[6px] border border-line bg-sand px-3 py-2 text-muted">
            Waiting for the microphone… If your browser asks, choose Allow. Start talking when the timer appears.
          </p>
        )}
        {phase === "recording" && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[6px] border border-line bg-sand px-3 py-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#A3201A]">
              <span className="size-2 animate-pulse rounded-full bg-[#C8340F]" aria-hidden="true" />
              Recording <span className="tabular-nums">{clock(elapsed)}</span>
            </span>
            <span className="h-2 w-24 overflow-hidden rounded-full bg-sand-2" aria-hidden="true" title="Turns green when we hear your voice">
              <span ref={meter} className="block h-full w-full origin-left rounded-full transition-transform duration-75" style={{ transform: "scaleX(0)", backgroundColor: "#9A9AA2" }} />
            </span>
            <span className="text-muted" role="status">
              {switching
                ? "Switching microphones…"
                : pending > 0
                  ? "Writing down what you said…"
                  : `Listening on ${micName || "your microphone"}. Your words appear in the box after each pause.`}
            </span>
          </div>
        )}
        {phase === "finishing" && (
          <p role="status" className="text-muted">
            Writing down the last bit…
          </p>
        )}
        {warning && phase !== "idle" && (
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
              value={chosen}
              onChange={(e) => void chooseMic(e.target.value)}
              disabled={phase === "finishing" || phase === "starting" || switching}
              className="max-w-full min-w-0 rounded-[6px] border border-field bg-white px-2 py-1.5 text-[13px] text-ink"
            >
              <option value="">Browser default</option>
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
