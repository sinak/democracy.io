import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { applyEdits, locate, refreshContexts, toggleAt, type AppliedEdit, type Edit } from "~/lib/applied-edits";
import { Link } from "react-router";
import { appendPhrase, mapCaret, replaceDraft } from "~/lib/voice";
import { promptForOwnAi } from "~/lib/own-ai-prompt";
import { buttonDark, buttonOutline } from "./site";
import { VoiceNote } from "./voice-note";
import { NewTab, useOutside } from "./embed";

type Tab = "words" | "ai";
/** The note under the Message box: "added" (new words, no edits), "edits" (with an undo list), "fuller" (an AI draft). */
export type MessageNote = "added" | "edits" | "fuller";

/** Notes this short can get an optional fuller version (matches THIN_WORDS on the server). */
const THIN_WORDS = 90;
const MIN_FULLER_LIMIT = 600;
const words = (t: string) => (t.trim() ? t.trim().split(/\s+/).length : 0);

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
   * Puts exactly this text into the Message box. note: which note to show under it ("edits" or
   * "fuller"), null to hide it, or leave out to keep whatever is showing.
   */
  onApply: (text: string, note?: MessageNote | null) => void;
  /** Hidden, but kept mounted (with its undo list), while a campaign letter is shown as written. */
  hidden?: boolean;
}) {
  const [tab, setTab] = useState<Tab>("words");
  return (
    <aside
      id="writing-help"
      hidden={props.hidden}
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
  hidden,
  voiceOff,
}: Parameters<typeof WritingHelp>[0] & { voiceOff: boolean }) {
  const hasDraft = draft.trim().length >= 10 && draft !== campaignLetter;
  const [stage, setStage] = useState<"vent" | "questions" | "edits">("vent");
  const [vent, setVent] = useState("");
  const [questions, setQuestions] = useState<string[]>([]);
  const [answers, setAnswers] = useState<string[]>([]);
  // The person's own version (saved while the fuller one is in the Message box), and what the
  // Message box held before we touched it.
  const [text, setText] = useState("");
  const [before, setBefore] = useState("");
  // What we put in the Message box, so we can tell whether they've changed it since.
  const placed = useRef("");
  // The Message box just before "Restore my earlier message", for "Undo restore".
  const [restoredFrom, setRestoredFrom] = useState<string | null>(null);
  const [edits, setEdits] = useState<AppliedEdit[]>([]);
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
    if (hidden) generation.current++;
  }, [hidden]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [news, setNews] = useState<NewsBrief | null>(null);
  const [topicId, setTopicId] = useState<string | null>(null);
  // A short note can also get a fuller version, which can swap places with theirs in the Message box.
  const [fuller, setFuller] = useState<string | null>(null);
  // The fuller version exactly as the AI wrote it, to tell whether they've edited it.
  const generatedFuller = useRef<string | null>(null);
  const [fullerState, setFullerState] = useState<"none" | "offer" | "loading" | "ready" | "failed">("none");
  // The request the fuller version is built from, kept until the person asks for it.
  const fullerBody = useRef<Record<string, unknown> | null>(null);
  const [view, setView] = useState<"own" | "fuller">("own");
  const fullerRequest = useRef(0);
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
  const voiceBorder = (key: string) => (voiceOwner === key ? "border-[#C8340F]" : "border-field");
  const ventRef = useRef<HTMLTextAreaElement>(null);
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
    if (stage === "edits") resultsRef.current?.focus();
    else if (stage === "questions") questionsRef.current?.focus();
    else ventRef.current?.focus();
  }, [stage]);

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
    setError(null);
    const started = draft;
    // A new story goes after what's already in the Message box (on a campaign, above the letter),
    // so it gets only the room that leaves.
    const keep = fromDraft ? "" : started.trim();
    const room = keep ? maxLength - keep.length - 2 : maxLength;
    if (room < 150) return setError("Your message is close to the length limit, so there's no room to add more. Shorten it first, or clear it to start fresh.");
    setBusy(true);
    const gen = generation.current;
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
    if (gen !== generation.current) return; // Started over, or switched to the campaign letter.
    if (!r || !r.draft) return setError(r?.error ?? "Something went wrong. Try again.");
    // Tightening their own draft without the AI would change nothing: say so and stay here.
    if (fromDraft && (r.error || r.aiOff)) {
      return setError(r.aiOff ? "Suggestions are off on this server. Your message is unchanged." : "Suggestions aren't available right now. Your message is unchanged. Try again in a minute.");
    }
    // They typed in the Message box while we worked: don't overwrite it.
    if (draftRef.current !== started) return setError("Your message changed while we were working. Try again when you're ready.");
    const { text: edited, applied } = applyEdits(fromDraft ? r.draft : r.draft.trim(), r.edits);
    // A new story goes above a campaign letter, and after anything else already in the Message box.
    const next = fromDraft || !keep ? edited : campaignLetter ? `${edited.trim()}\n\n${keep}` : `${keep}\n\n${edited.trim()}`;
    if (next.length > maxRef.current && next.length > started.length) {
      return setError("One of your offices takes shorter messages, so this no longer fits. Try again.");
    }
    setBefore(started);
    setRestoredFrom(null);
    // Contexts are read from the text that actually goes in the Message box.
    setEdits(refreshContexts(next, applied));
    placed.current = next;
    if (fromDraft ? applied.length > 0 : next !== started) onApply(next, applied.length ? "edits" : "added");
    if (r.news) setNews(r.news);
    generatedFuller.current = null;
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
          ? `Your message is in the Message box with ${applied.length === 1 ? "1 change" : `${applied.length} changes`} to make it clearer, listed below.`
          : "Your message is in the Message box.",
    );
    if (r.error) setError("Suggestions aren't available right now, so your words went in as you wrote them.");
    else if (r.aiOff) setError("Suggestions are off on this server, so your words went in as you wrote them.");
    setStage("edits");
  }

  // Only on a click: this is when the city and state go to the AI.
  async function writeFuller() {
    const current = draftRef.current;
    if (!fullerBody.current || !current.trim()) return;
    const id = ++fullerRequest.current;
    const gen = generation.current;
    setFullerState("loading");
    // Built from the Message box as it is now, so corrections made since count. If they've
    // rewritten it, the answers we asked about may no longer fit, so leave them out.
    const stale = current !== placed.current;
    const f = await post<{ fuller: string | null }>({
      step: "fuller",
      ...fullerBody.current,
      ...(stale ? { answers: [] } : {}),
      draft: current.trim(),
      recipients,
      maxLength,
      address: addressToken ?? null,
    }).catch(() => null);
    if (id !== fullerRequest.current || gen !== generation.current) return; // Started over meanwhile.
    // Focus was on the button that just went away.
    requestAnimationFrame(() => resultsRef.current?.focus());
    if (!f?.fuller) return setFullerState("failed");
    generatedFuller.current = f.fuller;
    setFuller(f.fuller);
    setFullerState("ready");
    if (draftRef.current !== current) {
      // They typed while we wrote: keep their words in the box and let them choose.
      setView("own");
      setStatus("A fuller version is ready. You kept typing, so your message is as you left it. Use the fuller version if you want it.");
      return;
    }
    setText(current);
    onApply(f.fuller, "fuller");
    setView("fuller");
    setStatus("The fuller version is in your Message box. It's an AI draft: check every fact and that it says what you mean.");
  }

  /** Swaps the Message box between their version and the fuller one, keeping edits made to either. */
  function switchTo(next: "own" | "fuller") {
    if (next === "fuller" && fuller !== null) {
      setText(draftRef.current);
      onApply(fuller, "fuller");
      setStatus("The fuller version is in your Message box. It's an AI draft: check every fact and that it says what you mean.");
    } else if (next === "own") {
      setFuller(draftRef.current);
      onApply(text, null);
      setStatus("Your version is back in the Message box.");
    }
    setView(next);
  }

  /** Undoes (or redoes) one edit at its own spot in the Message box, so the person's typing survives. */
  function toggle(i: number) {
    const e = edits[i];
    const r = toggleAt(draftRef.current, edits, i);
    if (!r) return;
    onApply(r.text);
    setEdits(r.edits);
    setStatus(e.undone ? `Redone: “${e.replacement || "(removed)"}”.` : `Undone: “${e.original}” is back.`);
  }

  /** Puts back what the Message box held before we touched it, with a way to change their mind. */
  function restore() {
    setRestoredFrom(draftRef.current);
    onApply(before, null);
    setStatus("Your earlier message is back in the Message box.");
  }

  function undoRestore() {
    // Only offered while the restored message is untouched, so nothing typed since is lost.
    if (restoredFrom === null || draftRef.current !== before) return;
    onApply(restoredFrom, view === "fuller" ? "fuller" : edits.length ? "edits" : "added");
    setRestoredFrom(null);
    setStatus("Restore undone. Your message is as it was.");
  }

  /** Resets the helper. Leaves the Message box alone, except an untouched fuller version goes back to theirs. */
  function startOver() {
    const untouchedFuller = view === "fuller" && generatedFuller.current !== null && draftRef.current === generatedFuller.current;
    onApply(untouchedFuller ? text : draftRef.current, null);
    generatedFuller.current = null;
    fullerRequest.current++;
    generation.current++;
    setError(null);
    setStatus("");
    setNews(null);
    setTopicId(null);
    setFuller(null);
    setFullerState("none");
    fullerBody.current = null;
    setRestoredFrom(null);
    setView("own");
    setStage("vent");
  }

  function reviewMessage(ev: React.MouseEvent) {
    const box = document.getElementById("message");
    if (!box) return;
    ev.preventDefault();
    box.scrollIntoView({ block: "center" });
    box.focus({ preventScroll: true });
  }

  if (stage === "edits") {
    const showingFuller = view === "fuller" && fuller !== null;
    const restored = restoredFrom !== null;
    // Undo restore only while the restored message is as we left it, so it can't wipe new typing.
    const canUndoRestore = restored && draft === before;
    // The offer follows the Message box: not for an empty note, a long one, or a tight limit.
    const n = words(draft);
    const canOffer = !restored && n > 0 && n < THIN_WORDS && maxLength >= MIN_FULLER_LIMIT;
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
        {error && <p role="alert" className="text-sm text-[#A3201A]">{error}</p>}
        {!showingFuller && !restored && edits.length > 0 && (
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
        {((fullerState === "offer" && canOffer) || fullerState === "loading") && (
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
        {fullerState === "ready" && fuller !== null && !restored && (
          <div>
            <button type="button" className={buttonOutline + " !px-3 !py-1.5 !text-sm"} onClick={() => switchTo(showingFuller ? "own" : "fuller")}>
              {showingFuller ? "Back to my version" : "Use the fuller version"}
            </button>
          </div>
        )}
        {news && <NewsBox news={news} />}
        <div className="flex flex-wrap gap-2 border-t border-line pt-3.5">
          <button type="button" className={buttonOutline + " !px-3 !py-1.5 !text-sm"} onClick={startOver}>
            Start over
          </button>
          {restored ? (
            canUndoRestore && (
              <button type="button" className={buttonOutline + " !px-3 !py-1.5 !text-sm"} onClick={undoRestore}>
                Undo restore
              </button>
            )
          ) : (
            before.trim() &&
            before !== draft && (
              <button type="button" className={buttonOutline + " !px-3 !py-1.5 !text-sm"} onClick={restore}>
                Restore my earlier message
              </button>
            )
          )}
        </div>
        {!restored && before.trim() && before !== draft && <p className="-mt-1.5 text-[13px] text-muted">Restoring also removes anything you've typed since. You can undo it.</p>}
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
                className={`min-w-0 flex-1 rounded-lg border bg-white p-2.5 text-base sm:text-[15px] ${voiceBorder(`q${i}`)}`}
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
        {error && <p role="alert" className="text-sm text-[#A3201A]">{error}</p>}
        <button type="button" className={buttonDark} disabled={busy || voiceBusy} onClick={() => tighten(false)}>
          {busy ? "Thinking…" : voiceBusy ? "Finish your voice answer first" : "Help me shape my message"}
        </button>
        <p className="text-[13px] leading-normal text-muted">We'll add your message to the Message box, with a few edits to make it clearer. You can undo any of them. Your notes aren't stored.</p>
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
          <button type="button" className={buttonOutline} disabled={busy || voiceBusy} onClick={() => tighten(true)}>
            {busy ? "Thinking…" : voiceBusy ? "Finish your voice note first" : "Tighten my message"}
          </button>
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
          className={`min-w-0 flex-1 rounded-[6px] border bg-white p-3 text-base leading-normal text-ink placeholder:text-placeholder ${voiceOwner === "vent" ? "border-[#C8340F]" : "border-field focus:border-ink"}`}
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
        <pre className="mt-2 max-h-64 overflow-auto rounded-lg border border-line bg-white p-3 text-[13px] whitespace-pre-wrap">{prompt}</pre>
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
