import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { dictationErrorMessage, newWords } from "~/lib/dictation";
import { promptForOwnAi } from "~/lib/own-ai-prompt";
import { buttonDark, buttonOutline } from "./site";

interface Edit {
  original: string;
  replacement: string;
  reason: string;
}

type Tab = "words" | "ai";

export function WritingHelp(props: {
  recipients: string[];
  maxLength: number;
  draft: string;
  subject: string;
  facts: string[];
  campaignLetter: string | null;
  /** The topic the page already knows: a campaign's, or one chosen on a topic page. */
  topicSlug?: string | null;
  /** The signed address token; the server reads only its city and state, for the fuller version of a short note. */
  addressToken?: string | null;
  onApply: (text: string, opts?: { scroll?: boolean }) => void;
}) {
  const [tab, setTab] = useState<Tab>("words");
  return (
    <aside
      id="writing-help"
      className="flex min-w-0 scroll-mt-4 flex-[1_1_340px] flex-col overflow-hidden rounded-[8px] border border-line bg-white shadow-[0_8px_24px_-16px_rgba(43,43,46,0.12)] lg:sticky lg:top-6"
      aria-labelledby="writing-help-h"
    >
      <div className="capitol-bar h-[4px] w-full" aria-hidden="true" />
      <h2 id="writing-help-h" className="px-5 pt-5 pb-3 font-display text-[24px] font-semibold text-ink sm:px-6">
        Writing help
      </h2>
      <div role="tablist" aria-label="Writing help" className="flex border-b border-line px-2 sm:px-3">
        {(
          [
            ["words", "Find your words"],
            ["ai", "Use your own AI"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            id={`tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            onClick={() => setTab(id)}
            className={`min-h-[48px] flex-1 cursor-pointer border-0 border-b-2 px-3 py-3 text-[14.5px] transition-colors ${
              tab === id
                ? "border-[#C8340F] bg-white font-semibold text-ink"
                : "border-transparent bg-transparent font-medium text-muted hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="p-5 sm:p-6">
        {tab === "words" ? <FindYourWords {...props} /> : <OwnAi {...props} />}
      </div>
    </aside>
  );
}

async function post<T>(body: unknown): Promise<T & { error?: string }> {
  const res = await fetch("/api/words", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return res.json();
}

export interface NewsBrief {
  name: string;
  slug: string;
  summary: string;
  sources: Array<{ title: string; url: string }>;
  generatedAt: string;
}

export function NewsBox({ news, onTopicPage = false }: { news: NewsBrief; onTopicPage?: boolean }) {
  const day = new Date(news.generatedAt).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  const Heading = onTopicPage ? "h2" : "h4";
  return (
    <section aria-labelledby="news-h" className={`rounded-lg border border-line bg-sand p-3.5 ${onTopicPage ? "text-[15px]" : "text-sm"}`}>
      <Heading id="news-h" className="font-semibold text-ink">
        {onTopicPage ? "What's happening now" : <>What's happening now: <Link to={`/topics/${news.slug}`}>{news.name}</Link></>}
      </Heading>
      <p className="mt-1.5 leading-relaxed text-body">{news.summary}</p>
      <ul className="mt-2 flex flex-col gap-1">
        {news.sources.map((s) => (
          <li key={s.url}>
            <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="break-words">
              {s.title}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[13px] text-muted">Summarized by AI from news searches on {day}. Check the sources before you rely on it.</p>
    </section>
  );
}

function FindYourWords({ recipients, maxLength, draft, facts, campaignLetter, topicSlug, addressToken, onApply }: Parameters<typeof WritingHelp>[0]) {
  const hasDraft = draft.trim().length >= 10 && draft !== campaignLetter;
  const [stage, setStage] = useState<"vent" | "questions" | "edits">("vent");
  const [vent, setVent] = useState("");
  const [questions, setQuestions] = useState<string[]>([]);
  const [answers, setAnswers] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [edits, setEdits] = useState<Array<Edit & { state: "open" | "accepted" | "rejected" }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [news, setNews] = useState<NewsBrief | null>(null);
  const [topicId, setTopicId] = useState<string | null>(null);
  // A short note can also get a fuller version: an editable draft of its own, shown in place of
  // the person's text while they look at it. Edits always apply to the person's own text.
  const [fuller, setFuller] = useState<string | null>(null);
  const [fullerState, setFullerState] = useState<"none" | "offer" | "loading" | "ready" | "failed">("none");
  // The request the fuller version is built from, kept until the person asks for it.
  const fullerBody = useRef<Record<string, unknown> | null>(null);
  const [view, setView] = useState<"own" | "fuller">("own");
  const fullerRequest = useRef(0);

  async function askQuestions() {
    setBusy(true);
    setError(null);
    const r = await post<{ questions: string[]; news?: NewsBrief | null; topicId?: string | null }>({ step: "questions", vent, recipients, topicSlug }).catch(() => null);
    setBusy(false);
    if (!r || r.error) return setError(r?.error ?? "Something went wrong. Try again.");
    setNews(r.news ?? null);
    setTopicId(r.topicId ?? null);
    setQuestions(r.questions);
    setAnswers(r.questions.map(() => ""));
    setStage("questions");
  }

  async function tighten(fromDraft: boolean) {
    setBusy(true);
    setError(null);
    const body = {
      draft: fromDraft ? draft : "",
      vent,
      answers: fromDraft ? [] : questions.map((q, i) => ({ question: q, answer: answers[i] ?? "" })),
      recipients,
      maxLength,
      topicId: fromDraft ? null : topicId,
      topicSlug,
    };
    const r = await post<{ draft: string; edits: Edit[]; thin?: boolean; aiOff?: boolean; news?: NewsBrief | null }>({ step: "tighten", ...body }).catch(() => null);
    setBusy(false);
    if (!r || !r.draft) return setError(r?.error ?? "Something went wrong. Try again.");
    setText(r.draft);
    setEdits(r.edits.map((e) => ({ ...e, state: "open" as const })));
    if (r.news) setNews(r.news);
    setFuller(null);
    setView("own");
    // Not on a campaign: there the story goes above a full campaign letter already.
    const offer = Boolean(r.thin) && !r.aiOff && !campaignLetter;
    fullerBody.current = offer ? { ...body, draft: r.draft } : null;
    setFullerState(offer ? "offer" : "none");
    if (r.error) setError(r.error);
    else if (r.aiOff) setError("Suggestions are off on this server. Your words are below.");
    else if (!r.edits.length && !offer) setError("No changes to suggest. It reads well as it is.");
    setStage("edits");
  }

  // Only on a click: this is when the city and state go to the AI.
  async function writeFuller() {
    if (!fullerBody.current) return;
    const id = ++fullerRequest.current;
    setFullerState("loading");
    const f = await post<{ fuller: string | null }>({ step: "fuller", ...fullerBody.current, address: addressToken ?? null }).catch(() => null);
    if (id !== fullerRequest.current) return; // Started over meanwhile.
    if (f?.fuller) {
      setFuller(f.fuller);
      setFullerState("ready");
      setView("fuller");
    } else setFullerState("failed");
  }

  function decide(i: number, accept: boolean) {
    const e = edits[i];
    if (accept) setText((t) => t.replace(e.original, e.replacement));
    setEdits((all) => all.map((x, j) => (j === i ? { ...x, state: accept ? "accepted" : "rejected" } : x)));
  }

  function startOver() {
    fullerRequest.current++;
    setError(null);
    setNews(null);
    setTopicId(null);
    setFuller(null);
    setFullerState("none");
    fullerBody.current = null;
    setView("own");
    setStage("vent");
  }

  if (stage === "edits") {
    const showingFuller = view === "fuller" && fuller !== null;
    // Edits were suggested for the person's own text: show them only with it, and only while they still apply.
    const shown = showingFuller ? [] : edits.map((e, i) => ({ e, i })).filter(({ e }) => e.state !== "open" || text.includes(e.original));
    return (
      <div className="flex flex-col gap-3.5">
        {(fullerState === "offer" || fullerState === "loading") && (
          <section aria-labelledby="fuller-h" className="flex flex-col gap-2 rounded-lg border border-line bg-sand p-3.5">
            <h3 id="fuller-h" className="text-[15px] font-semibold text-ink">Your message is short. Want a fuller version?</h3>
            <p className="text-[13.5px] leading-normal text-muted">
              AI can draft one from your words, your city and state, and general background on the issue. You check it and decide.
            </p>
            <div>
              <button type="button" className={buttonOutline + " !px-3 !py-1.5 !text-sm"} disabled={fullerState === "loading"} onClick={writeFuller}>
                {fullerState === "loading" ? "Writing…" : "Write a fuller version"}
              </button>
            </div>
          </section>
        )}
        {fullerState === "failed" && (
          <p role="status" className="text-sm text-muted">We couldn't write a fuller version right now. A sentence or two on why this matters to you will help.</p>
        )}
        {fullerState === "ready" && fuller !== null && (
          <section aria-labelledby="fuller-h" className="flex flex-col gap-2 rounded-lg border border-line bg-sand p-3.5">
            <h3 id="fuller-h" className="text-[15px] font-semibold text-ink">
              {showingFuller ? "You're looking at the fuller version" : "You're looking at your version"}
            </h3>
            <p className="text-[13.5px] leading-normal text-muted">
              {showingFuller
                ? "An AI draft, in the box below. Check every fact and that it says what you mean, and change anything that doesn't sound like you."
                : "Your own words, with the suggested edits below."}
            </p>
            <div>
              <button
                type="button"
                className={buttonOutline + " !px-3 !py-1.5 !text-sm"}
                aria-controls="fyw-text"
                onClick={() => {
                  const next = showingFuller ? "own" : "fuller";
                  // If the fuller version is already in the message, switching back puts theirs back too.
                  if (next === "own" && draft === fuller) onApply(text, { scroll: false });
                  setView(next);
                }}
              >
                {showingFuller ? "Back to my version" : "Show the fuller version"}
              </button>
            </div>
            <p role="status" className="sr-only">{showingFuller ? "The box below now shows the fuller version." : "The box below now shows your version."}</p>
          </section>
        )}
        {news && <NewsBox news={news} />}
        {shown.length > 0 && <p className="text-[15px] text-body">Suggestions for your words. Accept or skip each one; nothing changes unless you say so.</p>}
        {error && <p role="status" className="text-sm text-muted">{error}</p>}
        {shown.length > 0 && (
          <ul className="flex flex-col gap-2.5" aria-live="polite">
            {shown.map(({ e, i }) => (
              <li key={i} className={`rounded-lg border border-line bg-white p-3 text-sm ${e.state !== "open" ? "opacity-60" : ""}`}>
                <p>
                  <del className="text-[#A3201A]">{e.original}</del> <span aria-hidden="true">→</span> <ins className="text-[#1F6B3A] no-underline">{e.replacement}</ins>
                </p>
                {e.reason && <p className="mt-1 text-[13px] text-muted">{e.reason}</p>}
                {e.state === "open" ? (
                  <div className="mt-2 flex gap-2">
                    <button type="button" onClick={() => decide(i, true)} className={buttonDark + " !px-3 !py-1.5 !text-sm"}>Accept</button>
                    <button type="button" onClick={() => decide(i, false)} className={buttonOutline + " !px-3 !py-1.5 !text-sm"}>Skip</button>
                  </div>
                ) : (
                  <p className="mt-1 text-[13px] font-medium">{e.state === "accepted" ? "Accepted" : "Skipped"}</p>
                )}
              </li>
            ))}
          </ul>
        )}
        <label className="flex flex-col gap-1.5 text-sm font-semibold">
          {showingFuller ? "Fuller version (AI draft)" : "Your message so far"}
          <textarea
            id="fyw-text"
            value={showingFuller ? fuller : text}
            onChange={(ev) => (showingFuller ? setFuller(ev.target.value) : setText(ev.target.value))}
            rows={showingFuller ? 12 : 8}
            className="rounded-lg border border-field bg-white p-3 text-base leading-normal font-normal sm:text-[15px]"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={buttonDark} onClick={() => onApply(showingFuller ? fuller : text)}>
            {showingFuller ? "Use the fuller version as my message" : "Use this as my message"}
          </button>
          <button type="button" className={buttonOutline} onClick={startOver}>Start over</button>
        </div>
      </div>
    );
  }

  if (stage === "questions") {
    return (
      <div className="flex flex-col gap-3.5">
        <p className="text-[15px] font-semibold">A few questions</p>
        <p className="text-sm text-muted">Answer what you can, in a sentence or two. Skip any.</p>
        {news && <NewsBox news={news} />}
        {questions.map((q, i) => (
          <label key={i} className="flex flex-col gap-1.5 text-sm text-body">
            {q}
            <textarea rows={2} value={answers[i]} onChange={(e) => setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))} className="rounded-lg border border-field bg-white p-2.5 text-base sm:text-[15px]" />
          </label>
        ))}
        {error && <p role="alert" className="text-sm text-[#A3201A]">{error}</p>}
        <button type="button" className={buttonDark} disabled={busy} onClick={() => tighten(false)}>{busy ? "Thinking…" : "Help me shape my message"}</button>
        <p className="text-[13px] leading-normal text-muted">Next you'll see edits to accept or skip, and for a short message, an optional fuller version. Your notes aren't stored.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3.5">
      <p className="text-[15.5px] leading-relaxed text-body">
        Not sure what to say? Start messy. We'll ask a few questions and help you shape <em>your</em> words into a message. We never make anything up about you.
      </p>
      {hasDraft && (
        <div className="flex flex-col gap-2 rounded-[6px] border border-line bg-sand p-3.5">
          <p className="text-sm font-medium text-ink">Already have a draft?</p>
          <button type="button" className={buttonOutline} disabled={busy} onClick={() => tighten(true)}>{busy ? "Thinking…" : "Suggest edits to my message"}</button>
        </div>
      )}
      <label htmlFor="vent" className="text-[15px] font-semibold text-ink">What's on your mind?</label>
      <div className="flex flex-wrap items-start gap-2">
        <textarea
          id="vent"
          rows={4}
          value={vent}
          onChange={(e) => setVent(e.target.value)}
          placeholder="e.g. my kid's school has one counselor for 600 kids and nobody is doing anything"
          className="min-w-0 flex-1 rounded-[6px] border border-field bg-white p-3 text-base leading-normal text-ink placeholder:text-placeholder focus:border-ink"
        />
        <VoiceNote onText={(t) => setVent((v) => (v ? `${v} ${t}` : t))} />
      </div>
      {facts.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-[13px] text-muted">From your saved info (tap to add):</p>
          <div className="flex flex-wrap gap-2">
            {facts.map((f) => (
              <button key={f} type="button" onClick={() => setVent((v) => (v ? `${v}. ${f}` : f))} className="min-h-[38px] cursor-pointer rounded-[6px] border border-[#E5B8AC] bg-tint px-3 py-1.5 text-sm font-medium text-link">
                + {f}
              </button>
            ))}
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-[#A3201A]">{error}</p>}
      <button type="button" className={buttonDark + " w-full"} disabled={busy || vent.trim().length < 10} onClick={askQuestions}>{busy ? "Thinking…" : "Next: a few questions"}</button>
      <p className="text-[13.5px] leading-normal text-muted">Your notes and voice notes aren't stored.</p>
    </div>
  );
}

/**
 * Dictation with the browser's own speech recognition. The audio goes to the browser's
 * speech service (Google for Chrome, Apple for Safari), never to our servers.
 */
function VoiceNote({ onText }: { onText: (t: string) => void }) {
  const [supported, setSupported] = useState(false);
  const [on, setOn] = useState(false);
  const [heard, setHeard] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const rec = useRef<{ start(): void; stop(): void; abort(): void } | null>(null);
  const lastFinal = useRef("");
  const onTextRef = useRef(onText);
  onTextRef.current = onText;
  useEffect(() => {
    const W = window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any };
    const Ctor = W.SpeechRecognition ?? W.webkitSpeechRecognition;
    if (!Ctor) return;
    const r = new Ctor();
    r.lang = "en-US";
    r.continuous = true;
    // Interim results let us show words as they're heard, so people know it's working.
    r.interimResults = true;
    r.onstart = () => {
      lastFinal.current = "";
      setProblem(null);
      setHeard("");
      setOn(true);
    };
    r.onresult = (e: any) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const text: string = e.results[i][0].transcript;
        if (e.results[i].isFinal) {
          const added = newWords(lastFinal.current, text);
          lastFinal.current = text.trim();
          if (added) onTextRef.current(added);
        } else interim += text;
      }
      setHeard(interim.trim());
    };
    r.onerror = (e: any) => {
      const msg = dictationErrorMessage(String(e.error ?? ""));
      if (msg) setProblem(msg);
    };
    r.onend = () => {
      setOn(false);
      setHeard("");
    };
    rec.current = r;
    setSupported(true);
    return () => {
      r.onstart = r.onresult = r.onerror = r.onend = null;
      r.abort();
    };
  }, []);
  if (!supported) return null;
  return (
    <>
      <button
        type="button"
        aria-label={on ? "Stop voice note" : "Record a voice note"}
        aria-pressed={on}
        onClick={() => {
          setProblem(null);
          if (on) {
            rec.current?.stop();
            return;
          }
          try {
            rec.current?.start();
          } catch {
            // start() throws if recognition is already running (a fast double tap). Stop it so the next tap works.
            rec.current?.abort();
          }
        }}
        className={`inline-flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-[6px] border ${on ? "border-[#C8340F] bg-tint" : "border-field bg-white hover:border-ink"}`}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={on ? "#C8340F" : "#2B2B2E"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
        </svg>
      </button>
      <VoiceStatus on={on} heard={heard} problem={problem} />
    </>
  );
}

function VoiceStatus({ on, heard, problem }: { on: boolean; heard: string; problem: string | null }) {
  // basis-full puts this on its own line under the notes box (the parent row wraps).
  if (problem) return <p role="alert" className="basis-full text-[13px] leading-snug text-[#A3201A]">{problem}</p>;
  if (!on) return null;
  return (
    <p aria-live="polite" className="basis-full text-[13px] leading-snug text-muted">
      {heard ? <span className="italic">{heard}…</span> : "Listening. Tap again to stop."}
    </p>
  );
}

function OwnAi({ recipients, maxLength, draft, subject }: Parameters<typeof WritingHelp>[0]) {
  const [copied, setCopied] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const prompt = promptForOwnAi({ recipients, subject, maxLength, draft });
  return (
    <div className="flex flex-col gap-3.5">
      <p className="text-[15px] leading-normal text-body">Prefer ChatGPT, Claude or another assistant? Take everything it needs with you.</p>
      <button
        type="button"
        className={buttonDark}
        onClick={async () => {
          const ok = await navigator.clipboard?.writeText(prompt).then(() => true, () => false);
          // Without clipboard access, open the prompt so it can be copied by hand.
          if (!ok) {
            setShowPrompt(true);
            return;
          }
          setCopied(true);
          setTimeout(() => setCopied(false), 2500);
        }}
      >
        {copied ? "Copied. Paste it into your AI." : "Copy a prompt for my AI"}
      </button>
      {showPrompt && <p className="text-sm text-body">Your browser didn't let us copy it. Select the prompt below and copy it yourself.</p>}
      <details className="text-sm" open={showPrompt || undefined}>
        <summary className="cursor-pointer text-muted">See the prompt</summary>
        <pre className="mt-2 max-h-64 overflow-auto rounded-lg border border-line bg-white p-3 text-[13px] whitespace-pre-wrap">{prompt}</pre>
      </details>
      <p className="text-[13px] leading-normal text-muted">
        It says who you're writing to, the topic and the length limit, and asks your AI to interview you rather than write for you. Paste the result back into Message.
      </p>
      <p className="mt-2 text-sm font-semibold">Connect your assistant (MCP)</p>
      <p className="text-sm leading-normal text-body">
        Add Democracy.io to Claude or another MCP client to find legislators and prepare messages. You confirm every send with one click from an email we send you.
      </p>
      <Link to="/assistants" className="text-sm">Setup instructions</Link>
    </div>
  );
}
