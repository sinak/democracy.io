import { useEffect, useRef, useState } from "react";
import { buttonOutline, inputClass } from "./site";

/**
 * A read-only code box with a Copy button. When the browser blocks the
 * clipboard, the code is selected and the visitor is told to copy it by hand.
 */
export function CopyCode({ code, label, rows = 6, buttonText = "Copy code", buttonClassName = buttonOutline }: { code: string; label: string; rows?: number; buttonText?: string; buttonClassName?: string }) {
  const [copied, setCopied] = useState<"" | "yes" | "manual">("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Bumped when the code changes or the box goes away, so a clipboard write still in flight can't mark newer code as copied.
  const generation = useRef(0);
  // New code (a style changed on /embed-code) hasn't been copied yet.
  useEffect(() => {
    generation.current++;
    clearTimeout(timer.current);
    setCopied("");
  }, [code]);
  useEffect(
    () => () => {
      generation.current++;
      clearTimeout(timer.current);
    },
    [],
  );
  const done = (how: "yes" | "manual", gen: number) => {
    if (gen !== generation.current) return;
    clearTimeout(timer.current);
    setCopied(how);
    if (how === "manual") {
      ref.current?.focus();
      ref.current?.select();
    } else timer.current = setTimeout(() => setCopied(""), 2000);
  };
  return (
    <>
      <textarea
        ref={ref}
        readOnly
        value={code}
        rows={rows}
        aria-label={label}
        onFocus={(e) => e.currentTarget.select()}
        className={`${inputClass} font-mono text-[13px] leading-relaxed break-all`}
      />
      <div className="flex max-w-full flex-wrap items-center gap-3">
        <button
          type="button"
          className={buttonClassName}
          onClick={() => {
            const gen = generation.current;
            if (!navigator.clipboard) return done("manual", gen);
            navigator.clipboard.writeText(code).then(
              () => done("yes", gen),
              () => done("manual", gen),
            );
          }}
        >
          {copied === "yes" ? "Copied" : buttonText}
        </button>
        <span className="text-[14px] text-muted" aria-live="polite">
          {copied === "yes" ? (
            <span className="sr-only">{label} copied to clipboard</span>
          ) : copied === "manual" ? (
            "Your browser blocked copying. The text is selected. Press Ctrl+C (⌘C on a Mac), or on a phone choose Copy from the menu."
          ) : (
            ""
          )}
        </span>
      </div>
    </>
  );
}
