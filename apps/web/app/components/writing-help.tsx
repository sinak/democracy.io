import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { applyEdits, type Edit } from "~/lib/applied-edits";
import { Link } from "react-router";
import { appendPhrase, mapCaret, replaceDraft } from "~/lib/voice";
import { promptForOwnAi } from "~/lib/own-ai-prompt";
import { buttonDark, buttonOutline } from "./site";
import { VoiceNote } from "./voice-note";
import { NewTab, reveal, useOutside } from "./embed";

type Tab = "words" | "ai";
/**
 * The note under the Message box: "written" (their words, tidied, with a way back), "fuller" (an AI
 * draft built on them, with a way back), or "placed" (their words went in as they were).
 */
export type MessageNote = "written" | "fuller" | "placed";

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
   * Puts exactly this text into the Message box. note: which note to show under it, null to hide
   * it, or leave out to keep whatever is showing. animate: type it in, so the eye goes there.
   */
  onApply: (text: string, note?: MessageNote | null, opts?: { animate?: boolean }) => void;
  /** True while Writing help is writing the message, so the Message box can show it. */
  onWriting?: (writing: boolean) => void;
  /** Hidden, but kept mounted (with the way back to their own words), while a campaign letter is shown as written. */
  hidden?: boolean;
}) {
  const [tab, setTab] = useState<Tab>("words");
  return (
    <aside
      id="writing-help"
      hidden={props.hidden}
      className="flex min-w-0 scroll-mt-4 flex-[1_1_340px] flex-col overflow-hidden rounded-[8px] border border-line bg-paper shadow-[0_8px_24px_-16px_rgba(43,43,46,0.12)] lg:sticky lg:top-6"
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
                ? "border-link bg-paper font-semibold text-ink"
                : "border-transparent bg-transparent font-medium text-muted hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {/* Both panels stay mounted, so switching tabs keeps the way back to their own words. */}
      <div role="tabpanel" id="panel-words" aria-labelledby="tab-words" hidden={tab !== "words"} className="p-5 sm:p-6">
        <FindYourWords {...props} voiceOff={props.hidden || tab !== "words"} />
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

/** A link to another page of the site: in an embed it opens in a new tab. */
function AwayLink({ to, className, children }: { to: string; className?: string; children: React.ReactNode }) {
  const away = useOutside();
  return (
    <Link to={to} className={className} {...away}>
      {children}
      {away.target && <NewTab />}
    </Link>
  );
}

export function NewsBox({ news, onTopicPage = false }: { news: NewsBrief; onTopicPage?: boolean }) {
  const away = useOutside();
  const day = new Date(news.generatedAt).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  const Heading = onTopicPage ? "h2" : "h4";
  return (
    <section aria-labelledby="news-h" className={`rounded-lg border border-line bg-sand p-3.5 ${onTopicPage ? "text-[15px]" : "text-sm"}`}>
      <Heading id="news-h" className="font-semibold text-ink">
        {onTopicPage ? "What's happening now" : <>What's happening now: <Link to={`/topics/${news.slug}`} {...away}>{news.name}{away.target && <NewTab />}</Link></>}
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

function FindYourWords({
  recipients,
  maxLength,
  draft,
  facts,
  campaignLetter,
  topicSlug,
  addressToken,
  onApply,
  onWriting,
  hidden,
  voiceOff,
}: Parameters<typeof WritingHelp>[0] & { voiceOff: boolean }) {
  const hasDraft = draft.trim().length >= 10 && draft !== campaignLetter;
  const [stage, setStage] = useState<"vent" | "questions" | "done">("vent");
  const [vent, setVent] = useState("");
  const [questions, setQuestions] = useState<string[]>([]);
  const [answers, setAnswers] = useState<string[]>([]);
  // The two versions that can swap places in the Message box: their own words, exactly as they
  // gave them, and the one Writing help wrote. Whichever isn't showing keeps any edits made to it.
  const [own, setOwn] = useState("");
  const [written, setWritten] = useState("");
  const [view, setView] = useState<"written" | "own">("written");
  const [fullerUsed, setFullerUsed] = useState(false);
  const [status, setStatus] = useState("");
  // The Message box as it is now, for code that runs after an await.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // The limit can drop while we work (an office with a shorter one is picked).
  const maxRef = useRef(maxLength);
  maxRef.current = maxLength;
  // Bumped whenever an answer still on its way should be ignored: Start over, or the campaign
  // letter shown as written (which hides this helper).
  const generation = useRef(0);
  useEffect(() => {
    if (!hidden) return;
    generation.current++;
    working(false);
  }, [hidden]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [news, setNews] = useState<NewsBrief | null>(null);
  const [topicId, setTopicId] = useState<string | null>(null);
  /** Which box's voice note is recording or finishing ("vent", "q0", "q1"…), if any. Only one at a time. */
  const [voiceOwner, setVoiceOwner] = useState<string | null>(null);
  const voiceBusy = voiceOwner !== null;
  const voiceProps = (key: string) => {
    const other = voiceBusy && voiceOwner !== key;
    return {
      addressToken,
      hidden: voiceOff,
      disabled: busy || other,
      blockedReason: other ? "Finish the other recording first" : "Wait for the writing help to finish",
      onBusyChange: (b: boolean) => setVoiceOwner((o) => (b ? key : o === key ? null : o)),
    };
  };
  /** The box being dictated into gets the recording colour. */
  const voiceBorder = (key: string) => (voiceOwner === key ? "border-link" : "border-field");
  const ventRef = useRef<HTMLTextAreaElement>(null);
  // Words typed before the page finished loading, or restored by the browser, would be cleared by the next render.
  // Before paint, so a saved fact tapped as the page starts is added to them rather than lost.
  useLayoutEffect(() => setVent((was) => ventRef.current?.value ?? was), []);
  const answerRefs = useRef<Array<HTMLTextAreaElement | null>>([]);
  // Each box's text as it is now ("vent", "q0"…), and as dictation last left it.
  const textNow = useRef<Record<string, string>>({});
  textNow.current = { vent, ...Object.fromEntries(answers.map((a, i) => [`q${i}`, a])) };
  const voiceLeft = useRef<Record<string, string>>({});
  // The unbroken run of dictated words at the end of each box: the tidy pass may only touch that.
  const voiceSpan = useRef<Record<string, string>>({});
  // Where the cursor was in the box dictation is changing, to put it back once the new text is in.
  const caret = useRef<{ el: HTMLTextAreaElement; prev: string; from: number; to: number; dir: "forward" | "backward" | "none" } | null>(null);
  const scrollDown = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const c = caret.current;
    caret.current = null;
    if (c && document.activeElement === c.el && c.el.value !== c.prev) {
      c.el.setSelectionRange(mapCaret(c.prev, c.el.value, c.from), mapCaret(c.prev, c.el.value, c.to), c.dir);
    }
    const el = scrollDown.current;
    scrollDown.current = null;
    if (el) el.scrollTop = el.scrollHeight;
  });
  /**
   * Hooks one box up to its voice note. Dictation only builds on its own words: once the
   * person has typed in the box, a new phrase can't touch their text before it, and the
   * tidy pass is skipped. Their cursor stays where it was; otherwise the newest words
   * are scrolled into view.
   */
  const dictation = (key: string, el: () => HTMLTextAreaElement | null | undefined, set: (text: string) => void) => {
    const apply = (change: (text: string, ours: boolean) => string) => {
      const prev = textNow.current[key] ?? "";
      const next = change(prev, prev === voiceLeft.current[key]);
      if (next === prev) return;
      textNow.current[key] = voiceLeft.current[key] = next;
      const box = el();
      if (box && document.activeElement === box) {
        // Two changes before the box updates: keep the first snapshot, which matches what's on screen.
        if (caret.current?.el !== box) {
          caret.current = { el: box, prev: box.value, from: box.selectionStart, to: box.selectionEnd, dir: box.selectionDirection ?? "none" };
        }
      } else scrollDown.current = box ?? null;
      set(next);
    };
    return {
      onText: (t: string, joined: boolean) =>
        apply((x, ours) => {
          const join = joined && ours;
          voiceSpan.current[key] = join ? appendPhrase(voiceSpan.current[key] ?? "", t) : t;
          return appendPhrase(x, t, join);
        }),
      onReplace: (draft: string, tidy: string) =>
        apply((x, ours) => {
          const span = voiceSpan.current[key] ?? "";
          const fixed = replaceDraft(span, draft, tidy);
          if (!ours || fixed === span) return x;
          voiceSpan.current[key] = fixed;
          return replaceDraft(x, span, fixed);
        }),
    };
  };
  const resultsRef = useRef<HTMLHeadingElement>(null);
  const questionsRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  // The button that was pressed goes away when the stage changes: move keyboard and screen
  // reader focus to the start of the new stage.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    // Only when focus was in Writing help (on the button that's gone): never pull it from another field.
    if (!focusIsOurs()) return;
    if (stage === "done") {
      // Without scrolling: the eye should stay on the Message box, which is typing the result in.
      // On a phone that's screens above us, so leave focus be rather than move it out of sight.
      const h = resultsRef.current;
      const r = h?.getBoundingClientRect();
      if (h && r && r.top >= 0 && r.bottom <= window.innerHeight) h.focus({ preventScroll: true });
    } else if (stage === "questions") questionsRef.current?.focus();
    else ventRef.current?.focus();
  }, [stage]);

  // What the Message box held when we started writing. If they edit it meanwhile, stop at once:
  // their words win, and Send shouldn't wait on us.
  const writingFrom = useRef<string | null>(null);
  useEffect(() => {
    if (writingFrom.current === null || draft === writingFrom.current) return;
    generation.current++;
    working(false);
    setError("You changed your message, so we stopped and left it as you wrote it. Try again when you're ready.");
  }, [draft]);

  // Never leave the Message box looking busy after we've gone.
  useEffect(() => () => onWriting?.(false), []);

  function working(on: boolean) {
    setBusy(on);
    onWriting?.(on);
    if (!on) writingFrom.current = null;
  }

  /** Focus is in Writing help (or on nothing, after its button went away), not in a field they moved to. */
  function focusIsOurs() {
    const here = document.activeElement;
    return !here || here === document.body || Boolean(here.closest("#writing-help"));
  }

  /** Shows an error after writing stopped, and brings it into view: on a phone we scrolled up to the Message box. */
  function fail(message: string) {
    const ours = focusIsOurs();
    working(false);
    setError(message);
    // Only when they're still with us: never pull them out of a field they moved to.
    if (ours) requestAnimationFrame(() => reveal(document.getElementById("words-error")));
  }

  async function askQuestions() {
    setBusy(true);
    setError(null);
    const gen = generation.current;
    const r = await post<{ questions: string[]; news?: NewsBrief | null; topicId?: string | null }>({ step: "questions", vent, recipients, topicSlug }).catch(() => null);
    if (gen !== generation.current) return; // Started over, or switched to the campaign letter, meanwhile.
    setBusy(false);
    if (!r || r.error) return setError(r?.error ?? "Something went wrong. Try again.");
    setNews(r.news ?? null);
    setTopicId(r.topicId ?? null);
    setQuestions(r.questions);
    setAnswers(r.questions.map(() => ""));
    setStage("questions");
  }

  /**
   * Writes the message straight into the Message box: their words, cleaned up, and for a short
   * note a fuller version built on them. fromDraft: work on what's already in the Message box.
   */
  async function write(fromDraft: boolean) {
    setError(null);
    const started = draft;
    // A new story goes after what's already in the Message box (on a campaign, above the letter),
    // so it gets only the room that leaves.
    const keep = fromDraft ? "" : started.trim();
    const room = keep ? maxLength - keep.length - 2 : maxLength;
    if (room < 150) return setError("Your message is close to the length limit, so there's no room to add more. Shorten it first, or clear it to start fresh.");
    const combine = (story: string) => (!keep ? story : campaignLetter ? `${story.trim()}\n\n${keep}` : `${keep}\n\n${story.trim()}`);
    working(true);
    writingFrom.current = started;
    const gen = generation.current;
    const stale = () => gen !== generation.current;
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
    if (stale()) return; // Started over, or switched to the campaign letter.
    if (!r || !r.draft) return fail(r?.error ?? "Something went wrong. Try again.");
    // Working on their own draft without the AI would change nothing: say so and stay here.
    if (fromDraft && (r.error || r.aiOff)) {
      return fail(r.aiOff ? "Writing help is off on this server. Your message is unchanged." : "Writing help isn't available right now. Your message is unchanged. Try again in a minute.");
    }
    const theirs = fromDraft ? started : combine(r.draft);
    const next = fromDraft ? applyEdits(r.draft, r.edits).text : combine(applyEdits(r.draft.trim(), r.edits).text);
    // A short note gets a fuller version too (not on a campaign: there the story sits above a full letter).
    let fuller: string | null = null;
    // Not when there's already a message to add to: a full letter can't sit after another one.
    const wantFuller = Boolean(r.thin && !r.aiOff && !r.error && !campaignLetter && !keep);
    if (wantFuller) {
      const f = await post<{ fuller: string | null }>({
        step: "fuller",
        ...body,
        // Built on their own words as they gave them, not on our edits; the server also reads the
        // city and state from the address token.
        draft: r.draft.trim(),
        recipients,
        maxLength,
        address: addressToken ?? null,
      }).catch(() => null);
      if (stale()) return;
      fuller = f?.fuller ?? null;
    }
    if (r.news) setNews(r.news);
    // They typed in the Message box while we worked: don't overwrite it.
    if (draftRef.current !== started) return fail("You changed your message while we were working, so we left it as you wrote it. Try again when you're ready.");
    const result = fuller ?? next;
    // Don't push a message that fit over the limit (an office with a shorter one may have been picked
    // meanwhile). A new story that's too long still goes in: the character count shows what to trim.
    if (fromDraft && result.length > maxRef.current && started.length <= maxRef.current) {
      return fail("One of your offices takes shorter messages, so this no longer fits. Try again.");
    }
    working(false);
    setOwn(theirs);
    setWritten(result);
    setFullerUsed(Boolean(fuller));
    setView("written");
    const changed = result !== started;
    if (changed) onApply(result, result === theirs ? "placed" : fuller ? "fuller" : "written", { animate: true });
    const fullerFailed = wantFuller && !fuller;
    setStatus(
      fullerFailed && result === theirs
        ? "We couldn't write a fuller version right now, so your words are in the Message box as you wrote them. A sentence or two on why this matters to you will help."
        : fullerFailed
          ? "We tidied your message, but couldn't write a fuller version right now. A sentence or two on why this matters to you will help."
          : !changed
        ? "No changes needed. It reads well as it is."
        : fuller
          ? "We wrote a fuller message from your words and put it in the Message box. Check every fact, and that it says what you mean."
          : fromDraft
            ? "We tidied your message in the Message box. Read it through and change anything."
            : "Your message is in the Message box. Read it through and change anything.",
    );
    if (r.error) setError("Writing help isn't available right now, so your words went in as you wrote them.");
    else if (r.aiOff) setError("Writing help is off on this server, so your words went in as you wrote them.");
    setStage("done");
  }

  /** Swaps the Message box between their own words and the written version, keeping edits made to either. */
  function switchTo(next: "written" | "own") {
    if (next === view) return;
    // An emptied box isn't a version worth keeping.
    const current = draftRef.current.trim() ? draftRef.current : null;
    if (next === "own") {
      if (current !== null) setWritten(current);
      onApply(own, null);
      setStatus("Your own words are back in the Message box.");
    } else {
      if (current !== null) setOwn(current);
      onApply(written, fullerUsed ? "fuller" : "written");
      setStatus(fullerUsed ? "The fuller message is back in the Message box." : "The tidied message is back in the Message box.");
    }
    setView(next);
  }

  /** Resets the helper. Leaves the Message box as it is. */
  function startOver() {
    generation.current++;
    working(false);
    onApply(draftRef.current, null);
    setError(null);
    setStatus("");
    setNews(null);
    setTopicId(null);
    setView("written");
    setStage("vent");
  }

  function reviewMessage(ev: React.MouseEvent) {
    const box = document.getElementById("message");
    if (!box) return;
    ev.preventDefault();
    box.scrollIntoView({ block: "center" });
    // Also scrolls the host page of an embed, and moves focus.
    reveal(box);
  }

  if (stage === "done") {
    const canSwitch = written !== own;
    return (
      <div className="flex flex-col gap-3.5">
        <h3 ref={resultsRef} tabIndex={-1} aria-describedby="words-status" className="text-[15px] font-semibold text-ink outline-none">
          Your message
        </h3>
        <p id="words-status" role="status" className="-mt-2 text-[15px] leading-relaxed text-body">
          {status}
        </p>
        <p className="-mt-2 text-[15px]">
          <a href="#message" onClick={reviewMessage} className="font-medium underline">
            Review your message
          </a>
        </p>
        {error && <p id="words-error" role="alert" className="text-sm text-danger">{error}</p>}
        {news && <NewsBox news={news} />}
        <div className="flex flex-wrap gap-2 border-t border-line pt-3.5">
          {canSwitch && (
            <button type="button" className={buttonOutline + " !px-3 !py-1.5 !text-sm"} onClick={() => switchTo(view === "written" ? "own" : "written")}>
              {view === "written" ? "Use my own words instead" : fullerUsed ? "Use the fuller message" : "Use the tidied message"}
            </button>
          )}
          <button type="button" className={buttonOutline + " !px-3 !py-1.5 !text-sm"} onClick={startOver}>
            Start over
          </button>
        </div>
      </div>
    );
  }

  if (stage === "questions") {
    return (
      <div className="flex flex-col gap-3.5">
        <h3 ref={questionsRef} tabIndex={-1} className="text-[15px] font-semibold outline-none">
          A few questions
        </h3>
        <p className="text-sm text-muted">Answer what you can, in a sentence or two. Skip any.</p>
        {news && <NewsBox news={news} />}
        {questions.map((q, i) => (
          <div key={i} className="flex flex-col gap-1.5">
            <label htmlFor={`answer-${i}`} className="text-sm text-body">
              {q}
            </label>
            <div className="flex flex-wrap items-start gap-2">
              <textarea
                id={`answer-${i}`}
                ref={(el) => {
                  answerRefs.current[i] = el;
                }}
                rows={2}
                value={answers[i]}
                onChange={(e) => setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))}
                className={`min-w-0 flex-1 rounded-lg border bg-paper p-2.5 text-base sm:text-[15px] ${voiceBorder(`q${i}`)}`}
              />
              <VoiceNote
                {...voiceProps(`q${i}`)}
                compact
                label={questions.length > 1 ? `voice answer to question ${i + 1}` : "voice answer"}
                {...dictation(
                  `q${i}`,
                  () => answerRefs.current[i],
                  (text) => setAnswers((a) => a.map((x, j) => (j === i ? text : x))),
                )}
              />
            </div>
          </div>
        ))}
        {error && <p id="words-error" role="alert" className="text-sm text-danger">{error}</p>}
        <button type="button" className={buttonDark} disabled={busy || voiceBusy} onClick={() => write(false)}>
          {busy ? "Writing your message…" : voiceBusy ? "Finish your voice answer first" : "Write my message"}
        </button>
        <button type="button" className="-mt-1.5 min-h-[44px] cursor-pointer self-start border-0 bg-transparent px-0 text-sm font-medium text-link underline" onClick={startOver}>
          Back to my notes
        </button>
        <p className="text-[13px] leading-normal text-muted">We'll write your message into the Message box from your words. If it's short, AI builds a fuller one, using your city and state and background on the issue. You can switch back to your own words. Your notes aren't stored.</p>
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
          <button type="button" className={buttonOutline} disabled={busy || voiceBusy} onClick={() => write(true)}>
            {busy ? "Working on it…" : voiceBusy ? "Finish your voice note first" : "Improve my message"}
          </button>
          <p className="text-[13px] leading-normal text-muted">
            We tidy it in the Message box. If it's short, AI builds a fuller one, using your city and state and background on the issue. You can switch back to your own words.
          </p>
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
          className={`min-w-0 flex-1 rounded-[6px] border bg-paper p-3 text-base leading-normal text-ink placeholder:text-placeholder ${voiceOwner === "vent" ? "border-link" : "border-field focus:border-ink"}`}
        />
        <VoiceNote
          {...voiceProps("vent")}
          {...dictation("vent", () => ventRef.current, setVent)}
        />
      </div>
      {facts.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-[13px] text-muted">From your saved info (tap to add):</p>
          <div className="flex flex-wrap gap-2">
            {facts.map((f) => (
              <button key={f} type="button" onClick={() => setVent((v) => (v ? `${v}. ${f}` : f))} className="min-h-[38px] cursor-pointer rounded-[6px] border border-tint-line bg-tint px-3 py-1.5 text-sm font-medium text-link">
                + {f}
              </button>
            ))}
          </div>
        </div>
      )}
      {error && <p id="words-error" role="alert" className="text-sm text-danger">{error}</p>}
      <button type="button" className={buttonDark + " w-full"} disabled={busy || voiceBusy || vent.trim().length < 10} onClick={askQuestions}>
        {busy ? "Thinking…" : voiceBusy ? "Finish your voice note first" : "Next: a few questions"}
      </button>
      <p className="text-[13.5px] leading-normal text-muted">
        Your notes aren't stored. Voice notes are sent a phrase at a time to be turned into text (Whisper, on Cloudflare); the audio isn't kept.{" "}
        <AwayLink to="/privacy">Privacy</AwayLink>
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
        <pre className="mt-2 max-h-64 overflow-auto rounded-lg border border-line bg-paper p-3 text-[13px] whitespace-pre-wrap">{prompt}</pre>
      </details>
      <p className="text-[13px] leading-normal text-muted">
        It says who you're writing to, the topic and the length limit, and asks your AI to interview you rather than write for you. Paste the result back into Message.
      </p>
      <p className="mt-2 text-sm font-semibold">Connect your assistant (MCP)</p>
      <p className="text-sm leading-normal text-body">
        Add Democracy.io to Claude or another MCP client to find legislators and prepare messages. You confirm every send with one click from an email we send you.
      </p>
      <AwayLink to="/assistants" className="text-sm">Setup instructions</AwayLink>
    </div>
  );
}
