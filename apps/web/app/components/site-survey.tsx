// The question on the sent page: did you use Democracy.io before the December
// 2026 redesign, which do you prefer, and anything to add? (Sina, 2026-12-16.)
//
// It appears only once the page's JavaScript is running, and only until it has
// been answered or skipped in this browser, so the server never renders it and
// nobody is asked twice. Each step is posted as it's answered (/api/site-survey),
// so a visitor who stops after the first tap still counts. Nothing about the
// visitor or their message goes with it.
import { useEffect, useRef, useState } from "react";
import { buttonDark, buttonOutline, inputClass } from "~/components/site";
import { MAX_SURVEY_COMMENT, SURVEY_SEEN_KEY, type SurveyAnswer, type SurveyPreference } from "~/lib/site-survey";

type Step = "hidden" | "used" | "prefers" | "comment" | "done";

/** What the comment box asks, given the answers so far. */
export function commentQuestion(usedOld: boolean, prefers: SurveyPreference | null): string {
  if (!usedOld) return "Thanks. How did that go? Tell us anything we should change.";
  if (prefers === "old") return "Thanks for saying so. What did the old site do better?";
  if (prefers === "new") return "Glad to hear it. Is there anything you miss, or anything we should change?";
  return "Thanks. Is there anything you miss, or anything we should change?";
}

function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // Older browsers and plain-http pages: the same shape, from random bytes.
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function remember(value: "answered" | "skipped") {
  try {
    localStorage.setItem(SURVEY_SEEN_KEY, value);
  } catch {
    /* storage is off: they may be asked again, which is fine */
  }
}

async function post(answer: SurveyAnswer): Promise<boolean> {
  try {
    const res = await fetch("/api/site-survey", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(answer),
      // So a tap just before leaving the page still arrives.
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}

const choice = buttonOutline + " w-full sm:w-auto";

export function SiteSurvey() {
  const [step, setStep] = useState<Step>("hidden");
  const [usedOld, setUsedOld] = useState(false);
  const [prefers, setPrefers] = useState<SurveyPreference | null>(null);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const id = useRef("");
  const question = useRef<HTMLParagraphElement>(null);
  const shown = useRef(false);

  useEffect(() => {
    let seen: string | null = null;
    try {
      seen = localStorage.getItem(SURVEY_SEEN_KEY);
    } catch {
      /* storage is off: ask */
    }
    if (seen) return;
    id.current = newId();
    setStep("used");
  }, []);

  // After an answer, move to the next question so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (step === "hidden") return;
    if (!shown.current) {
      shown.current = true;
      return;
    }
    question.current?.focus();
  }, [step]);

  if (step === "hidden") return null;

  const answer = (over: Partial<SurveyAnswer> = {}): SurveyAnswer => ({ id: id.current, usedOld, prefers, comment: null, ...over });

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-line p-6" aria-labelledby="survey-h">
      <h2 id="survey-h" className="font-display text-xl font-semibold">
        {step === "done" ? "Thank you" : "One quick question"}
      </h2>

      {step === "used" && (
        <>
          <p ref={question} tabIndex={-1} className="text-[15px] text-body outline-none">
            We rebuilt Democracy.io in December 2026. Did you use the old site?
          </p>
          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap">
            <button
              type="button"
              className={choice}
              onClick={() => {
                setUsedOld(true);
                remember("answered");
                void post(answer({ usedOld: true }));
                setStep("prefers");
              }}
            >
              Yes, I used the old site
            </button>
            <button
              type="button"
              className={choice}
              onClick={() => {
                setUsedOld(false);
                remember("answered");
                void post(answer({ usedOld: false, prefers: null }));
                setStep("comment");
              }}
            >
              No, this is my first time
            </button>
          </div>
          <button
            type="button"
            className="-my-2 inline-flex min-h-[44px] items-center self-start text-sm text-muted underline underline-offset-2 hover:no-underline"
            onClick={() => {
              remember("skipped");
              setStep("hidden");
            }}
          >
            Don't ask me this
          </button>
        </>
      )}

      {step === "prefers" && (
        <>
          <p ref={question} tabIndex={-1} className="text-[15px] text-body outline-none">
            Which do you prefer?
          </p>
          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap">
            {(
              [
                ["new", "The new site"],
                ["old", "The old site"],
                ["same", "About the same"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={choice}
                onClick={() => {
                  setPrefers(value);
                  void post(answer({ prefers: value }));
                  setStep("comment");
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}

      {step === "comment" && (
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const text = comment.trim();
            if (!text) return setStep("done");
            setSending(true);
            setFailed(false);
            const ok = await post(answer({ comment: text }));
            setSending(false);
            if (ok) setStep("done");
            else setFailed(true);
          }}
        >
          <p ref={question} tabIndex={-1} className="text-[15px] text-body outline-none">
            <label htmlFor="survey-comment">{commentQuestion(usedOld, prefers)}</label>
          </p>
          <textarea
            id="survey-comment"
            className={inputClass + " min-h-[96px]"}
            value={comment}
            maxLength={MAX_SURVEY_COMMENT}
            onChange={(e) => setComment(e.target.value)}
            aria-describedby="survey-hint"
          />
          <p id="survey-hint" className="text-[13px] text-muted">
            Optional. We read every answer, and nothing ties it to you or your message.
          </p>
          {failed && (
            <p role="alert" className="text-sm text-danger">
              We couldn't save that. Please try again.
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <button className={buttonDark} disabled={sending}>
              {sending ? "Sending…" : "Send"}
            </button>
            <button type="button" className={buttonOutline} disabled={sending} onClick={() => setStep("done")}>
              Nothing to add
            </button>
          </div>
        </form>
      )}

      {step === "done" && (
        <p ref={question} tabIndex={-1} className="text-[15px] text-body outline-none">
          That helps us decide what to work on next.
        </p>
      )}
    </section>
  );
}
