// The floating Feedback button, bottom right on every page, and the panel it
// opens. Reports go to /api/feedback as JSON (the same handler as the full
// /feedback page, which the button links to until the page's JavaScript is
// running), so a failure stays in the panel and the page isn't reloaded; from
// there they go through hourly triage to the private issue
// tracker the AI fixer works from (docs/feedback-loop.md). With "Include
// technical details" on (the default), the report carries a snapshot from
// lib/feedback-context.ts, taken when the panel opens; "See exactly what's
// sent" shows that same snapshot.
//
// The panel is a native modal <dialog>: the page behind it is inert, Escape
// closes it, and focus returns to where it was. On phones it's a bottom sheet
// that stays above the on-screen keyboard.
import { clearDiagSteps } from "~/lib/diag-client";
import { useEffect, useId, useRef, useState } from "react";
import { useLocation, useRouteLoaderData } from "react-router";
import { buttonPrimary } from "~/components/site";
import { MAX_FEEDBACK, type FeedbackKind } from "~/lib/constants";
import {
  clearPageProblem,
  currentProblem,
  onProblemChange,
  OPEN_EVENT,
  resetFeedbackContext,
  technicalDetails,
  type OpenFeedbackDetail,
  type PageProblem,
  type TechnicalDetails,
} from "~/lib/feedback-context";
import { routeTemplate } from "~/lib/route-template";

const KINDS: Array<{ value: FeedbackKind; label: string }> = [
  { value: "problem", label: "Something’s wrong" },
  { value: "idea", label: "Idea" },
  { value: "other", label: "Other" },
];
const PLACEHOLDERS: Record<FeedbackKind, string> = {
  problem: "What were you trying to do, and what happened instead?",
  idea: "What would make Democracy.io better for you?",
  other: "What would you like us to know?",
};
const EMAIL_HINTS: Record<FeedbackKind, string> = {
  problem: "We’ll email you if we fix it.",
  idea: "We’ll email you if we build it.",
  other: "Only so we can reply.",
};
const NARROW = "(max-width: 639px)";

type ActionResult = { sent: true; kind: FeedbackKind } | { sent: false; errors: string[] };

function BubbleIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
      <path d="M4 5h16v11H8l-4 4z" />
    </svg>
  );
}

function isTextField(el: Element | null): boolean {
  return (
    el instanceof HTMLElement &&
    (el.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, select') || el.isContentEditable)
  );
}

export function FeedbackButton() {
  const { pathname } = useLocation();
  const signedIn = Boolean(useRouteLoaderData<{ user: { signedIn: boolean } | null }>("root")?.user?.signedIn);
  const [sending, setSending] = useState(false);
  const [serverErrors, setServerErrors] = useState<string[] | null>(null);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<PageProblem | null>(null);
  const [kind, setKind] = useState<FeedbackKind>("problem");
  const [message, setMessage] = useState("");
  const [email, setEmail] = useState("");
  const [include, setInclude] = useState(true);
  const [snapshot, setSnapshot] = useState<TechnicalDetails | null>(null);
  const [localError, setLocalError] = useState<{ field: "message" | "email"; text: string } | null>(null);
  const [done, setDone] = useState<{ kind: FeedbackKind; withEmail: boolean } | null>(null);
  const [typingElsewhere, setTypingElsewhere] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const pill = useRef<HTMLAnchorElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const doneButton = useRef<HTMLButtonElement>(null);
  const firstPath = useRef(pathname);
  const wasSignedIn = useRef(signedIn);
  const id = useId();
  const hidden = pathname === "/feedback";

  // The button says "Report a problem" while a failure the page showed is on screen.
  useEffect(() => {
    setProblem(currentProblem());
    return onProblemChange(() => setProblem(currentProblem()));
  }, []);
  // Moving to another page closes the panel (the page that showed an error clears that itself when it goes).
  useEffect(() => {
    if (pathname !== firstPath.current) setOpen(false);
    firstPath.current = pathname;
  }, [pathname]);

  // Signing out (or deleting the account) forgets the unsent draft and the recent steps, so the next person on this browser can't open them.
  useEffect(() => {
    if (wasSignedIn.current && !signedIn) {
      setOpen(false);
      setMessage("");
      setEmail("");
      setDone(null);
      setServerErrors(null);
      resetFeedbackContext();
      clearDiagSteps();
    }
    wasSignedIn.current = signedIn;
  }, [signedIn]);

  // On a phone, the round button steps out of the way while someone types into the page.
  useEffect(() => {
    const narrow = matchMedia(NARROW);
    const update = () => setTypingElsewhere(narrow.matches && isTextField(document.activeElement) && !dialog.current?.contains(document.activeElement));
    const later = () => requestAnimationFrame(update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", later);
    narrow.addEventListener("change", update);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", later);
      narrow.removeEventListener("change", update);
    };
  }, []);

  function show(want?: FeedbackKind, offices?: string[]) {
    const p = currentProblem();
    setDone(null);
    setLocalError(null);
    // A report still sending keeps its answer visible.
    if (!sending) setServerErrors(null);
    setKind(want ?? (p ? "problem" : kind));
    // One snapshot, taken now: it's what the preview shows and what's sent (only if the box is ticked).
    const failed = (offices?.length ? offices : p?.offices ?? []).filter((o) => /^[A-Z]\d{6}$/.test(o)).slice(0, 5);
    setSnapshot({ ...technicalDetails(), ...(failed.length ? { failed_offices: failed } : {}) });
    setOpen(true);
  }
  const showRef = useRef(show);
  showRef.current = show;

  // Open and close the native dialog with the state.
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // A mouse goes straight to typing; on a phone the keyboard would cover the form, so the heading gets focus.
      (matchMedia("(pointer: fine)").matches ? messageRef.current : title.current)?.focus();
    } else if (!open && d.open) d.close();
  }, [open]);

  // Other parts of the site (the error page, failed sends, the footer) can open the panel.
  useEffect(() => {
    if (hidden) return;
    const onOpen = (ev: Event) => {
      ev.preventDefault();
      const detail = (ev as CustomEvent<OpenFeedbackDetail>).detail ?? {};
      showRef.current(detail.kind, detail.offices);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, [hidden]);

  // While open: the page behind doesn't scroll, and the panel stays above an on-screen keyboard
  // (iOS shrinks only the visual viewport), on phones in either orientation and on tablets.
  useEffect(() => {
    const vv = window.visualViewport;
    const d = dialog.current;
    if (!open || !d) return;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    const narrow = matchMedia(NARROW);
    const place = () => {
      if (!vv) return;
      const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      if (!covered && !narrow.matches) {
        d.style.bottom = "";
        d.style.maxHeight = "";
        return;
      }
      const gap = narrow.matches ? 0 : 8;
      d.style.bottom = `${covered + gap}px`;
      d.style.maxHeight = `${Math.round(vv.height * (narrow.matches ? 0.92 : 1) - gap * 2)}px`;
    };
    place();
    vv?.addEventListener("resize", place);
    vv?.addEventListener("scroll", place);
    return () => {
      root.style.overflow = overflow;
      vv?.removeEventListener("resize", place);
      vv?.removeEventListener("scroll", place);
      d.style.bottom = "";
      d.style.maxHeight = "";
    };
  }, [open]);

  // Close on a click in the dimmed area only when the press started there too (not a text selection dragged out).
  const pressedOutside = useRef(false);

  useEffect(() => {
    if (done && open) doneButton.current?.focus();
  }, [done, open]);

  if (hidden) return null;

  const status = sending ? "Sending…" : localError ? localError.text : serverErrors ? serverErrors.join(" ") : "";
  const bad = !sending && Boolean(localError || serverErrors);
  const heading = problem ? "Report a problem" : "Send feedback";
  const offices = snapshot?.failed_offices ?? [];

  function submit(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    if (sending) return;
    const text = message.trim();
    if (text.length < 5) {
      setLocalError({ field: "message", text: "Tell us a little more first." });
      messageRef.current?.focus();
      return;
    }
    if (email.trim() && !emailRef.current?.checkValidity()) {
      setLocalError({ field: "email", text: "That email doesn’t look right. Leave it blank if you don’t need a reply." });
      emailRef.current?.focus();
      return;
    }
    setLocalError(null);
    const form = new FormData(ev.currentTarget);
    form.set("from", routeTemplate(location.pathname));
    if (include && snapshot) form.set("details", JSON.stringify(snapshot));
    const sent = { kind, withEmail: Boolean(email.trim()) };
    setServerErrors(null);
    setSending(true);
    // The fields are read-only meanwhile, so nothing typed later is lost; on any failure the draft stays.
    fetch("/api/feedback", { method: "POST", body: form, headers: { Accept: "application/json" } })
      .then(async (res) => {
        const result = (await res.json().catch(() => null)) as ActionResult | null;
        if (result?.sent) {
          setDone(sent);
          setMessage("");
          setEmail("");
          clearPageProblem();
        } else {
          setServerErrors(result?.errors?.length ? result.errors : ["We couldn’t send that just now. Please try again in a minute."]);
        }
      })
      .catch(() => setServerErrors(["We couldn’t send that. Check your connection and try again; what you wrote is still here."]))
      .finally(() => setSending(false));
  }

  const clearError = (which: "message" | "email") => {
    if (localError?.field === which) setLocalError(null);
    setServerErrors(null);
  };

  const doneText =
    done?.kind === "problem"
      ? done.withEmail
        ? "We read every report. If we fix it, we’ll email you once the fix is live."
        : "We read every report, and we’ll look into it."
      : done?.kind === "idea"
        ? done.withEmail
          ? "We read every idea, and we’ll email you if we build it."
          : "We read every idea. Small improvements often ship within a few days."
        : "We read every message.";

  const problemNote = problem
    ? problem.logged
      ? "We logged this error automatically. What were you doing when it happened?"
      : offices.length
        ? "Tell us what happened. With technical details on, we’ll include which offices didn’t accept your message (never your letter)."
        : "Tell us what happened, and what you expected."
    : null;

  const field =
    "w-full rounded-[8px] border bg-paper px-3 text-base text-ink placeholder:text-placeholder read-only:bg-sand focus:border-ink focus:outline-2 focus:outline-offset-0 focus:outline-ink/15";

  return (
    <div data-feedback-ui className="print:hidden">
      {/* A link to the full form until JavaScript runs; then it opens the panel. */}
      <a
        ref={pill}
        href="/feedback"
        aria-haspopup="dialog"
        aria-label={problem ? "Report a problem" : "Feedback"}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          show();
        }}
        className={`fixed right-3 bottom-[max(12px,env(safe-area-inset-bottom))] z-[60] inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border pr-4 pl-3.5 text-[14px] font-semibold no-underline shadow-[0_1px_0_rgba(0,0,0,0.06),0_10px_24px_-12px_rgba(0,0,0,0.55)] transition-[color,background-color,border-color,opacity,translate] sm:right-4 sm:bottom-4 ${
          problem ? "border-link bg-link !text-paper hover:border-link-hover hover:bg-link-hover" : "border-link/45 bg-paper !text-link hover:border-link hover:bg-tint"
        } ${typingElsewhere ? "pointer-events-none translate-y-2 opacity-0" : ""}`}
      >
        <BubbleIcon className="h-4 w-4 flex-none" />
        {/* Words on every screen size: an icon alone reads as a live-chat widget. */}
        <span aria-hidden="true">
          {problem ? "Report a problem" : "Feedback"}
        </span>
      </a>

      <dialog
        ref={dialog}
        aria-labelledby={`${id}-title`}
        onClose={() => {
          setOpen(false);
          // The browser puts focus back where it was; if that was nowhere, use the button.
          requestAnimationFrame(() => {
            if (document.activeElement === document.body) pill.current?.focus();
          });
        }}
        onPointerDown={(e) => {
          pressedOutside.current = e.target === dialog.current;
        }}
        onClick={(e) => {
          // The dialog element itself is only hit outside the panel's box (its contents fill it).
          if (e.target === dialog.current && pressedOutside.current) dialog.current.close();
          pressedOutside.current = false;
        }}
        className="fixed inset-x-0 top-auto bottom-0 z-[61] m-0 hidden max-h-[92dvh] open:flex w-full max-w-none flex-col overflow-hidden rounded-t-2xl border-0 border-t border-line bg-overlay p-0 text-[15px] leading-normal text-ink shadow-[0_-12px_40px_-12px_rgba(0,0,0,0.4)] backdrop:bg-scrim/35 sm:right-4 sm:bottom-[68px] sm:left-auto sm:max-h-[calc(100dvh-96px)] sm:w-[400px] sm:max-w-[calc(100vw-32px)] sm:rounded-2xl sm:border sm:shadow-[0_1px_0_rgba(0,0,0,0.05),0_22px_48px_-20px_rgba(0,0,0,0.5)] sm:backdrop:bg-scrim/15 motion-safe:open:animate-[feedback-in_.16s_ease-out]"
      >
        <div aria-hidden="true" className="capitol-bar h-1 flex-none" />
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
          <div className="flex items-center justify-between pt-4 pb-3">
            <h2 ref={title} id={`${id}-title`} tabIndex={-1} className="font-display text-[22px] leading-tight font-bold focus:outline-none">
              {heading}
            </h2>
            <button
              type="button"
              aria-label="Close"
              onClick={() => dialog.current?.close()}
              className="-mr-2.5 inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-sand hover:text-ink"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>

          {done ? (
            <div role="status" className="flex flex-col gap-2 pb-1">
              <p className="text-[17px] font-semibold">Thanks, that’s sent.</p>
              <p className="text-body">{doneText}</p>
              <button ref={doneButton} type="button" onClick={() => dialog.current?.close()} className={`${buttonPrimary} mt-2 self-start`}>
                Close
              </button>
            </div>
          ) : (
            <form method="post" action="/feedback" noValidate onSubmit={submit} className="flex flex-col">
              <fieldset className="mb-4 flex flex-wrap gap-1 rounded-[10px] border border-field p-1" disabled={sending}>
                <legend className="sr-only">What’s this about?</legend>
                {KINDS.map((k) => (
                  <label
                    key={k.value}
                    className={`flex min-h-11 flex-[1_1_auto] cursor-pointer items-center justify-center rounded-[7px] px-2.5 text-center text-[14px] leading-tight font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ink ${
                      kind === k.value ? "bg-tint text-link-hover ring-1 ring-inset ring-tint-line forced-colors:outline-2 forced-colors:outline-[Highlight]" : "text-body hover:bg-sand"
                    }`}
                  >
                    <input type="radio" name="kind" value={k.value} checked={kind === k.value} onChange={() => setKind(k.value)} className="sr-only" />
                    {k.label}
                  </label>
                ))}
              </fieldset>

              {problemNote && kind === "problem" && <p className="mb-4 rounded-[8px] bg-tint px-3 py-2 text-[14px] text-body">{problemNote}</p>}

              <label htmlFor={`${id}-msg`} className="mb-1.5 text-[14px] font-semibold">
                Your message
              </label>
              <textarea
                ref={messageRef}
                id={`${id}-msg`}
                name="message"
                rows={4}
                maxLength={MAX_FEEDBACK}
                value={message}
                readOnly={sending}
                onChange={(e) => {
                  setMessage(e.target.value);
                  clearError("message");
                }}
                placeholder={PLACEHOLDERS[kind]}
                aria-invalid={localError?.field === "message" || undefined}
                aria-describedby={`${id}-msg-hint ${id}-status`}
                className={`${field} min-h-[96px] resize-y py-2.5 ${localError?.field === "message" ? "border-link" : "border-field"}`}
              />
              <p id={`${id}-msg-hint`} className="mt-1.5 mb-4 text-[13px] text-muted">
                Please leave out personal details, and don’t paste your letter to Congress.
              </p>

              <label htmlFor={`${id}-email`} className="mb-1.5 text-[14px] font-semibold">
                Email <span className="font-normal text-muted">(optional)</span>
              </label>
              <input
                ref={emailRef}
                id={`${id}-email`}
                name="email"
                type="email"
                maxLength={254}
                autoComplete="email"
                value={email}
                readOnly={sending}
                onChange={(e) => {
                  setEmail(e.target.value);
                  clearError("email");
                }}
                placeholder="you@example.com"
                aria-invalid={localError?.field === "email" || undefined}
                aria-describedby={`${id}-email-hint ${id}-status`}
                className={`${field} min-h-11 py-2 ${localError?.field === "email" ? "border-link" : "border-field"}`}
              />
              <p id={`${id}-email-hint`} className="mt-1.5 mb-3 text-[13px] text-muted">
                {EMAIL_HINTS[kind]}
              </p>

              {/* The email hint above says we'll email them when it's fixed. */}
              <input type="hidden" name="notify_when_fixed" value="1" />
              {/* Bots fill every field; people never see this one. */}
              <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
                <label>
                  Leave this empty
                  <input name="dio_extra_field" tabIndex={-1} autoComplete="off" />
                </label>
              </div>

              <label className="flex min-h-11 cursor-pointer items-start gap-2.5 py-2.5 text-[14px] font-semibold">
                <input
                  type="checkbox"
                  checked={include}
                  disabled={sending}
                  onChange={(e) => setInclude(e.target.checked)}
                  aria-describedby={`${id}-include-note`}
                  className="mt-px h-5 w-5 flex-none accent-link"
                />
                Include technical details
              </label>
              <p id={`${id}-include-note`} className="mb-1 ml-[30px] text-[13px] text-muted">
                Your browser and screen size, recent errors, and your last few steps on Democracy.io: the pages you opened and which buttons and links you clicked.{offices.length ? " Also which offices didn’t accept your message." : ""} Never what you typed or what a page shows. Unticked, we only get the page you’re on.
              </p>
              <details className="mb-4 ml-[30px] text-[13px]">
                <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold text-link">See exactly what’s sent</summary>
                <pre
                  tabIndex={0}
                  aria-label="The technical details that will be sent"
                  className="mt-1 max-h-[220px] overflow-auto rounded-[8px] border border-line bg-sand p-2.5 font-mono text-[11.5px] leading-snug break-words whitespace-pre-wrap text-body"
                >
                  {include && snapshot ? JSON.stringify(snapshot, null, 2) : JSON.stringify({ page: { path: routeTemplate(pathname) } }, null, 2)}
                </pre>
              </details>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <button type="submit" disabled={sending} className={`${buttonPrimary} min-h-11 px-6`}>
                  {sending ? "Sending…" : "Send"}
                </button>
                <p id={`${id}-status`} role="status" aria-live="polite" className={`m-0 min-w-0 flex-1 text-[14px] ${bad ? "font-semibold text-link" : "text-muted"}`}>
                  {status}
                </p>
              </div>
              <p className="mt-4 text-[13px] text-muted">
                Your email is only used to reply or to tell you it’s fixed. An AI model writes the summary our developers and AI tools work from, without personal details.{" "}
                <a href="/privacy" target="_blank" rel="noopener" className="inline-flex min-h-11 items-center underline sm:min-h-0">
                  Privacy policy<span className="sr-only"> (opens in a new tab)</span>
                </a>
              </p>
            </form>
          )}
        </div>
      </dialog>
    </div>
  );
}
