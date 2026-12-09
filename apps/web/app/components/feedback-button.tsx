// The floating Feedback button, bottom right on every page, and the panel it
// opens. Reports go to the /feedback route's action, the same place as the
// full /feedback page (which still works without JavaScript), and from there
// through hourly triage to the private issue tracker the AI fixer works from
// (docs/feedback-loop.md). With "Include technical details" on (the default),
// the report carries what lib/feedback-context.ts collects; "See exactly
// what's sent" shows it first.
import { useEffect, useId, useRef, useState } from "react";
import { useFetcher, useLocation } from "react-router";
import { buttonPrimary } from "~/components/site";
import { MAX_FEEDBACK, type FeedbackKind } from "~/lib/constants";
import {
  clearPageProblem,
  isProblemShown,
  onProblemChange,
  OPEN_EVENT,
  technicalDetails,
} from "~/lib/feedback-context";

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
  problem: "We’ll email you once it’s fixed.",
  idea: "We’ll email you if we build it.",
  other: "Only so we can reply.",
};

type ActionResult = { sent: true; kind: FeedbackKind } | { sent: false; errors: string[] };

function BubbleIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
      <path d="M4 5h16v11H8l-4 4z" />
    </svg>
  );
}

export function FeedbackButton() {
  const { pathname } = useLocation();
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState(false);
  const [kind, setKind] = useState<FeedbackKind>("problem");
  const [message, setMessage] = useState("");
  const [email, setEmail] = useState("");
  const [include, setInclude] = useState(true);
  const [preview, setPreview] = useState("");
  const [localError, setLocalError] = useState<{ field: "message" | "email"; text: string } | null>(null);
  const [done, setDone] = useState<FeedbackKind | null>(null);
  const [sentWithEmail, setSentWithEmail] = useState(false);
  const pill = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const doneButton = useRef<HTMLButtonElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const firstPath = useRef(pathname);
  const id = useId();

  // The button says "Report a problem" while a failure the page showed is on screen.
  useEffect(() => {
    setProblem(isProblemShown());
    return onProblemChange(() => setProblem(isProblemShown()));
  }, []);
  // A new page starts fresh.
  useEffect(() => {
    if (pathname !== firstPath.current) clearPageProblem();
    firstPath.current = pathname;
  }, [pathname]);

  function show(want?: FeedbackKind) {
    lastFocus.current = document.activeElement as HTMLElement | null;
    setDone(null);
    setLocalError(null);
    if (want) setKind(want);
    else if (isProblemShown()) setKind("problem");
    setOpen(true);
  }
  function hide() {
    setOpen(false);
    const back = lastFocus.current;
    requestAnimationFrame(() => (back && back !== document.body && document.contains(back) ? back : pill.current)?.focus());
  }

  // Other parts of the site (the error page) can open the panel.
  useEffect(() => {
    if (pathname === "/feedback") return;
    const onOpen = (ev: Event) => {
      ev.preventDefault();
      show((ev as CustomEvent<{ kind?: FeedbackKind }>).detail?.kind);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  });

  // On opening: a mouse goes straight to typing; on a phone the keyboard would cover the form, so the heading gets focus.
  useEffect(() => {
    if (!open || done) return;
    const fine = typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;
    (fine ? messageRef.current : title.current)?.focus();
  }, [open, done]);

  // Close on a click outside the panel.
  useEffect(() => {
    if (!open) return;
    const onDown = (ev: PointerEvent) => {
      const t = ev.target as Node;
      if (panel.current?.contains(t) || pill.current?.contains(t)) return;
      hide();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  });

  // The server's answer.
  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if (fetcher.data.sent) {
      setDone(fetcher.data.kind);
      setMessage("");
      setEmail("");
      clearPageProblem();
    }
  }, [fetcher.state, fetcher.data]);
  useEffect(() => {
    if (done) doneButton.current?.focus();
  }, [done]);

  if (pathname === "/feedback") return null;

  const sending = fetcher.state !== "idle";
  const serverErrors = fetcher.state === "idle" && fetcher.data && !fetcher.data.sent ? fetcher.data.errors : null;
  const status = sending ? "Sending…" : localError ? localError.text : serverErrors ? serverErrors.join(" ") : "";
  const bad = !sending && Boolean(localError || serverErrors);
  const heading = problem ? "Report a problem" : "Send feedback";

  function refreshPreview(on = include) {
    setPreview(on ? JSON.stringify(technicalDetails(), null, 2) : JSON.stringify({ page: { path: location.pathname } }, null, 2));
  }

  function submit(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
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
    form.set("from", location.pathname);
    if (include) form.set("details", JSON.stringify(technicalDetails()));
    setSentWithEmail(Boolean(email.trim()));
    fetcher.submit(form, { method: "post", action: "/feedback" });
  }

  function onKeyDown(ev: React.KeyboardEvent) {
    if (ev.key === "Escape") {
      ev.stopPropagation();
      hide();
      return;
    }
    if (ev.key !== "Tab" || !panel.current) return;
    // Tab stays inside the panel while it's open.
    const items = Array.from(panel.current.querySelectorAll<HTMLElement>('button, input:not([tabindex="-1"]), textarea, summary, pre[tabindex="0"]')).filter(
      (e) => e.offsetParent !== null && !(e as HTMLButtonElement).disabled,
    );
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (ev.shiftKey && (document.activeElement === first || document.activeElement === title.current)) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  }

  const doneText =
    done === "problem"
      ? sentWithEmail
        ? "We read every report. If we fix it, we’ll email you once the fix is live."
        : "We read every report, and we’ll look into it."
      : done === "idea"
        ? sentWithEmail
          ? "We read every idea, and we’ll email you if we build it."
          : "We read every idea. Small improvements often ship within a few days."
        : "We read every message.";

  return (
    <div data-feedback-ui className="print:hidden">
      <button
        ref={pill}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-panel` : undefined}
        aria-label={problem ? "Report a problem" : "Feedback"}
        onClick={() => (open ? hide() : show())}
        className={`fixed right-3 bottom-[max(12px,env(safe-area-inset-bottom))] z-[60] inline-flex h-11 w-11 cursor-pointer items-center justify-center gap-2 rounded-full border bg-white text-[14px] font-semibold shadow-[0_1px_0_rgba(43,43,46,0.04),0_8px_22px_-12px_rgba(43,43,46,0.45)] transition-colors sm:right-4 sm:bottom-4 sm:h-auto sm:w-auto sm:py-2 sm:pr-3.5 sm:pl-3 ${
          problem ? "border-link text-link hover:bg-tint" : "border-field text-body hover:border-ink hover:text-ink"
        } ${open ? "border-ink text-ink" : ""}`}
      >
        <BubbleIcon className="h-[19px] w-[19px] sm:h-4 sm:w-4" />
        <span aria-hidden="true" className="sr-only sm:not-sr-only">
          {problem ? "Report a problem" : "Feedback"}
        </span>
      </button>

      {open && (
        <>
          {/* On a phone the panel is a sheet over a dimmed page. */}
          <div className="fixed inset-0 z-[60] bg-ink/35 sm:hidden" aria-hidden="true" />
          <div
            ref={panel}
            id={`${id}-panel`}
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${id}-title`}
            onKeyDown={onKeyDown}
            className="capitol-top fixed inset-x-0 bottom-0 z-[61] max-h-[92dvh] overflow-y-auto rounded-t-2xl border-t border-line px-5 pb-[max(20px,env(safe-area-inset-bottom))] text-[15px] leading-normal text-ink shadow-[0_-12px_40px_-12px_rgba(43,43,46,0.35)] sm:inset-x-auto sm:right-4 sm:bottom-[68px] sm:max-h-[calc(100dvh-96px)] sm:w-[min(400px,calc(100vw-32px))] sm:rounded-2xl sm:border sm:shadow-[0_1px_0_rgba(43,43,46,0.05),0_22px_48px_-20px_rgba(43,43,46,0.45)] motion-safe:animate-[feedback-in_.16s_ease-out]"
          >
            <div className="flex items-center justify-between pt-4 pb-3">
              <h2 ref={title} id={`${id}-title`} tabIndex={-1} className="font-display text-[22px] leading-tight font-bold focus:outline-none">
                {heading}
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={hide}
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
                <button ref={doneButton} type="button" onClick={hide} className={`${buttonPrimary} mt-2 self-start`}>
                  Close
                </button>
              </div>
            ) : (
              <fetcher.Form method="post" action="/feedback" noValidate onSubmit={submit} className="flex flex-col">
                <fieldset className="mb-4 flex gap-1 rounded-[10px] border border-field p-1">
                  <legend className="sr-only">What’s this about?</legend>
                  {KINDS.map((k) => (
                    <label
                      key={k.value}
                      className={`flex min-h-[40px] flex-1 cursor-pointer items-center justify-center rounded-[7px] px-1 text-center text-[14px] font-semibold whitespace-nowrap has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ink ${
                        kind === k.value ? "bg-tint text-link-hover" : "text-body hover:bg-sand"
                      }`}
                    >
                      <input type="radio" name="kind" value={k.value} checked={kind === k.value} onChange={() => setKind(k.value)} className="sr-only" />
                      {k.label}
                    </label>
                  ))}
                </fieldset>

                {problem && kind === "problem" && (
                  <p className="mb-4 rounded-[8px] bg-tint px-3 py-2 text-[14px] text-body">
                    We logged this error automatically. What were you doing when it happened?
                  </p>
                )}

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
                  onChange={(e) => {
                    setMessage(e.target.value);
                    if (localError?.field === "message") setLocalError(null);
                  }}
                  placeholder={PLACEHOLDERS[kind]}
                  aria-invalid={localError?.field === "message" || undefined}
                  aria-describedby={`${id}-msg-hint ${id}-status`}
                  className={`min-h-[96px] w-full resize-y rounded-[8px] border bg-white px-3 py-2.5 text-base text-ink placeholder:text-placeholder focus:border-ink focus:outline-2 focus:outline-offset-0 focus:outline-ink/15 ${
                    localError?.field === "message" ? "border-link" : "border-field"
                  }`}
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
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (localError?.field === "email") setLocalError(null);
                  }}
                  placeholder="you@example.com"
                  aria-invalid={localError?.field === "email" || undefined}
                  aria-describedby={`${id}-email-hint ${id}-status`}
                  className={`min-h-[44px] w-full rounded-[8px] border bg-white px-3 py-2 text-base text-ink placeholder:text-placeholder focus:border-ink focus:outline-2 focus:outline-offset-0 focus:outline-ink/15 ${
                    localError?.field === "email" ? "border-link" : "border-field"
                  }`}
                />
                <p id={`${id}-email-hint`} className="mt-1.5 mb-4 text-[13px] text-muted">
                  {EMAIL_HINTS[kind]}
                </p>

                {/* Bots fill every field; people never see this one. */}
                <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
                  <label>
                    Leave this empty
                    <input name="dio_extra_field" tabIndex={-1} autoComplete="off" />
                  </label>
                </div>

                <div className="flex items-start gap-2.5">
                  <input
                    id={`${id}-include`}
                    type="checkbox"
                    checked={include}
                    onChange={(e) => {
                      setInclude(e.target.checked);
                      refreshPreview(e.target.checked);
                    }}
                    aria-describedby={`${id}-include-note`}
                    className="mt-[3px] h-[18px] w-[18px] flex-none accent-[#C2340F]"
                  />
                  <label htmlFor={`${id}-include`} className="text-[14px] font-semibold">
                    Include technical details about this page
                  </label>
                </div>
                <p id={`${id}-include-note`} className="mt-1 mb-2 ml-7 text-[13px] text-muted">
                  The page, your browser and screen size, recent errors, and the last few buttons you clicked here. Never what you typed into a form.
                </p>
                <details className="mb-4 ml-7 text-[13px]" onToggle={(e) => (e.currentTarget.open ? refreshPreview() : undefined)}>
                  <summary className="inline-flex min-h-[32px] cursor-pointer items-center font-semibold text-link">See exactly what’s sent</summary>
                  <pre tabIndex={0} aria-label="The technical details that will be sent" className="mt-1.5 max-h-[220px] overflow-auto rounded-[8px] border border-line bg-sand p-2.5 font-mono text-[11.5px] leading-snug break-words whitespace-pre-wrap text-body">
                    {preview}
                  </pre>
                </details>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <button type="submit" disabled={sending} className={`${buttonPrimary} min-h-[44px] px-6`}>
                    {sending ? "Sending…" : "Send"}
                  </button>
                  <p id={`${id}-status`} role="status" aria-live="polite" className={`m-0 min-w-0 flex-1 text-[14px] ${bad ? "font-semibold text-link" : "text-muted"}`}>
                    {status}
                  </p>
                </div>
                <p className="mt-4 text-[12.5px] text-muted">
                  An AI model sorts reports and removes personal details before anyone works on them. Your email is only used to reply to you.{" "}
                  <a href="/privacy">Privacy</a>
                </p>
              </fetcher.Form>
            )}
          </div>
        </>
      )}
    </div>
  );
}
