import { useRef, useState } from "react";
import { applyEdits, locate, toggleEdit as toggledText, type AppliedEdit, type Edit } from "~/lib/applied-edits";
import { Link } from "react-router";
import { appendPhrase } from "~/lib/voice";
import { promptForOwnAi } from "~/lib/own-ai-prompt";
import { buttonDark, buttonOutline } from "./site";
import { VoiceNote } from "./voice-note";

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
  /** The write page's signed address token: for voice notes, and the server reads only its city and state for the fuller version of a short note. */
  addressToken: string;
  /**
   * Puts exactly this text into the Message box. announce: show the "added to your message" note.
   */
  onApply: (text: string, opts?: { announce?: boolean }) => void;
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
      {/* Both panels stay mounted, so switching tabs keeps the undo list and "Back to my version". */}
      <div role="tabpanel" id="panel-words" aria-labelledby="tab-words" hidden={tab !== "words"} className="p-5 sm:p-6">
        <FindYourWords {...props} />
      </div>
      <div role="tabpanel" id="panel-ai" aria-labelledby="tab-ai" hidden={tab !== "ai"} className="p-5 sm:p-6">
        <OwnAi {...props} />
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
  // The person's own version (saved while the fuller one is in the Message box), and what the
  // Message box held before we touched it.
  const [text, setText] = useState("");
  const [before, setBefore] = useState("");
  const [edits, setEdits] = useState<AppliedEdit[]>([]);
  const [status, setStatus] = useState("");
  // The Message box as it is now, for code that runs after an await.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [news, setNews] = useState<NewsBrief | null>(null);
  const [topicId, setTopicId] = useState<string | null>(null);
  // A short note can also get a fuller version, which can swap places with theirs in the Message box.
  const [fuller, setFuller] = useState<string | null>(null);
  const [fullerState, setFullerState] = useState<"none" | "offer" | "loading" | "ready" | "failed">("none");
  // The request the fuller version is built from, kept until the person asks for it.
  const fullerBody = useRef<Record<string, unknown> | null>(null);
  const [view, setView] = useState<"own" | "fuller">("own");
  const fullerRequest = useRef(0);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const ventRef = useRef<HTMLTextAreaElement>(null);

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
    const started = draft;
    // On a campaign, a new story goes above the letter, so it gets the room the letter leaves.
    const room = campaignLetter && !fromDraft ? Math.max(200, maxLength - campaignLetter.length - 2) : maxLength;
    const body = {
      draft: fromDraft ? draft : "",
      vent,
      answers: fromDraft ? [] : questions.map((q, i) => ({ question: q, answer: answers[i] ?? "" })),
      recipients,
      maxLength: room,
      topicId: fromDraft ? null : topicId,
      topicSlug,
    };
    const r = await post<{ draft: string; edits: Edit[]; thin?: boolean; aiOff?: boolean; news?: NewsBrief | null }>({ step: "tighten", ...body }).catch(() => null);
    setBusy(false);
    if (!r || !r.draft) return setError(r?.error ?? "Something went wrong. Try again.");
    // They typed in the Message box while we worked: don't overwrite it.
    if (draftRef.current !== started) return setError("Your message changed while we were working. Try again when you're ready.");
    const { text: edited, applied } = applyEdits(r.draft, r.edits);
    // A new story goes above whatever is in the Message box on a campaign (the letter); otherwise it replaces it.
    const next = fromDraft ? edited : campaignLetter && started.trim() ? `${edited.trim()}\n\n${started.trim()}` : edited;
    setBefore(started);
    setEdits(applied);
    if (next !== started) onApply(next, { announce: true });
    if (r.news) setNews(r.news);
    setFuller(null);
    setView("own");
    // Not on a campaign: there the story goes above a full campaign letter already.
    const offer = Boolean(r.thin) && !r.aiOff && !campaignLetter;
    fullerBody.current = offer ? { ...body, draft: r.draft } : null;
    setFullerState(offer ? "offer" : "none");
    setStatus(
      fromDraft && !applied.length
        ? "No changes needed. It reads well as it is."
        : applied.length
          ? `Done. Your message is in the Message box with ${applied.length === 1 ? "1 change" : `${applied.length} changes`} to make it clearer, listed below.`
          : "Done. Your message is in the Message box.",
    );
    if (r.error) setError("Suggestions aren't available right now, so your words went in as you wrote them.");
    else if (r.aiOff) setError("Suggestions are off on this server, so your words went in as you wrote them.");
    setStage("edits");
  }

  // Only on a click: this is when the city and state go to the AI.
  async function writeFuller() {
    if (!fullerBody.current) return;
    const id = ++fullerRequest.current;
    setFullerState("loading");
    // Built from the Message box as it is now, so corrections made since count.
    const current = draftRef.current;
    const f = await post<{ fuller: string | null }>({
      step: "fuller",
      ...fullerBody.current,
      draft: current.trim() || (fullerBody.current.draft as string),
      recipients,
      maxLength,
      address: addressToken ?? null,
    }).catch(() => null);
    if (id !== fullerRequest.current) return; // Started over meanwhile.
    if (f?.fuller) {
      setFuller(f.fuller);
      setFullerState("ready");
      // Save their version as it is right now, after any typing during the wait.
      setText(draftRef.current);
      onApply(f.fuller);
      setView("fuller");
      setStatus("The fuller version is in your Message box. It's an AI draft: check every fact and that it says what you mean.");
    } else setFullerState("failed");
  }

  /** Swaps the Message box between their version and the fuller one, keeping edits made to either. */
  function switchTo(next: "own" | "fuller") {
    if (next === "fuller" && fuller !== null) {
      setText(draftRef.current);
      onApply(fuller);
      setStatus("The fuller version is in your Message box. It's an AI draft: check every fact and that it says what you mean.");
    } else if (next === "own") {
      setFuller(draftRef.current);
      onApply(text);
      setStatus("Your version is back in the Message box.");
    }
    setView(next);
  }

  /** Undoes (or redoes) one edit at its own spot in the Message box, so the person's typing survives. */
  function toggle(i: number) {
    const e = edits[i];
    const next = toggledText(draftRef.current, e);
    if (next === null) return;
    onApply(next);
    setEdits((all) => all.map((x, j) => (j === i ? { ...x, undone: !x.undone } : x)));
    setStatus(e.undone ? `Redone: “${e.replacement || "(removed)"}”.` : `Undone: “${e.original}” is back.`);
  }

  /** Resets the helper. Leaves the Message box alone unless restore is set. */
  function startOver(restore = false) {
    if (restore) onApply(before);
    fullerRequest.current++;
    setError(null);
    setStatus("");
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
    const reviewLink = (
      <a href="#message" className="font-medium underline lg:hidden">
        Review your message
      </a>
    );
    return (
      <div className="flex flex-col gap-3.5">
        <p role="status" className="text-[15px] leading-relaxed text-body">
          {status} {reviewLink}
        </p>
        {error && <p role="alert" className="text-sm text-[#A3201A]">{error}</p>}
        {!showingFuller && edits.length > 0 && (
          <section aria-labelledby="changes-h" className="flex flex-col gap-2">
            <h3 id="changes-h" className="text-sm font-semibold text-ink">What we changed</h3>
            <ul className="flex flex-col gap-2">
              {edits.map((e, i) => {
                const found = locate(draft, e) >= 0;
                const shown = e.replacement || "(removed)";
                return (
                  <li key={i} className="rounded-lg border border-line bg-white p-3 text-sm">
                    {e.undone ? (
                      <p>
                        <span className="text-body">{e.original}</span> <span className="text-[13px] text-muted">(kept your wording)</span>
                      </p>
                    ) : (
                      <p>
                        <del className="text-[#A3201A]">{e.original}</del> <span aria-hidden="true">→</span>{" "}
                        <ins className="text-[#1F6B3A] no-underline">{shown}</ins>
                      </p>
                    )}
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3">
                      {e.reason && !e.undone && <p className="text-[13px] text-muted">{e.reason}</p>}
                      {found ? (
                        <button
                          type="button"
                          onClick={() => toggle(i)}
                          aria-label={e.undone ? `Redo: change “${e.original}” to “${shown}”` : `Undo: change “${shown}” back to “${e.original}”`}
                          className="-my-1.5 ml-auto min-h-[44px] cursor-pointer border-0 bg-transparent px-2 text-[13.5px] font-medium text-link underline"
                        >
                          {e.undone ? "Redo" : "Undo"}
                        </button>
                      ) : (
                        <p className="ml-auto text-[13px] text-muted">Edited by you</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {(fullerState === "offer" || fullerState === "loading") && (
          <section aria-labelledby="fuller-h" className="flex flex-col gap-2 rounded-lg border border-line bg-sand p-3.5">
            <h3 id="fuller-h" className="text-[15px] font-semibold text-ink">Your message is short. Want a fuller version?</h3>
            <p className="text-[13.5px] leading-normal text-muted">
              AI can draft one from your message, your city and state, and general background on the issue. You can switch back any time.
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
          <div>
            <button type="button" className={buttonOutline + " !px-3 !py-1.5 !text-sm"} onClick={() => switchTo(showingFuller ? "own" : "fuller")}>
              {showingFuller ? "Back to my version" : "Use the fuller version"}
            </button>
          </div>
        )}
        {news && <NewsBox news={news} />}
        <div className="flex flex-wrap gap-2 border-t border-line pt-3.5">
          <button type="button" className={buttonOutline + " !px-3 !py-1.5 !text-sm"} onClick={() => startOver()}>
            Start over
          </button>
          {before.trim() && before !== draft && (
            <button type="button" className={buttonOutline + " !px-3 !py-1.5 !text-sm"} onClick={() => startOver(true)}>
              Restore my earlier message
            </button>
          )}
        </div>
        {before.trim() && before !== draft && <p className="-mt-1.5 text-[13px] text-muted">Restoring also removes anything you've typed since.</p>}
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
        <p className="text-[13px] leading-normal text-muted">We'll put your message in the Message box with a few edits to make it clearer. You can undo any of them. Your notes aren't stored.</p>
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
          <button type="button" className={buttonOutline} disabled={busy} onClick={() => tighten(true)}>{busy ? "Thinking…" : "Tighten my message"}</button>
        </div>
      )}
      <label htmlFor="vent" className="text-[15px] font-semibold text-ink">What's on your mind?</label>
      <div className="flex flex-wrap items-start gap-2">
        <textarea
          id="vent"
          ref={ventRef}
          rows={4}
          value={vent}
          onChange={(e) => setVent(e.target.value)}
          placeholder="e.g. my kid's school has one counselor for 600 kids and nobody is doing anything"
          className="min-w-0 flex-1 rounded-[6px] border border-field bg-white p-3 text-base leading-normal text-ink placeholder:text-placeholder focus:border-ink"
        />
        <VoiceNote
          addressToken={addressToken}
          onBusyChange={setVoiceBusy}
          onText={(t) => {
            setVent((v) => appendPhrase(v, t));
            // Keep the newest words in view, unless the person is editing in the box.
            requestAnimationFrame(() => {
              const el = ventRef.current;
              if (el && document.activeElement !== el) el.scrollTop = el.scrollHeight;
            });
          }}
        />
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
      <button type="button" className={buttonDark + " w-full"} disabled={busy || voiceBusy || vent.trim().length < 10} onClick={askQuestions}>
        {busy ? "Thinking…" : voiceBusy ? "Finish your voice note first" : "Next: a few questions"}
      </button>
      <p className="text-[13.5px] leading-normal text-muted">
        Your notes aren't stored. Voice notes are sent a phrase at a time to be turned into text (Whisper, on Cloudflare); the audio isn't kept.{" "}
        <Link to="/privacy">Privacy</Link>
      </p>
    </div>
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
