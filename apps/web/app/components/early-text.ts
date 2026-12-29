import { useEffect, useState } from "react";

/**
 * What a box should hold once React runs the page. `initial` is what the server put in it, `early`
 * what it held just before React started, `now` what it holds just after. React keeps early typing in
 * a box that started empty, but puts a textarea's own starting text back over it.
 */
export function typedText(initial: string, early: string | null, now: string): string {
  return now !== initial ? now : (early ?? now);
}

/**
 * Keeps words typed into a text box before the page's scripts ran (slow phones), or put back by the
 * browser on a reload. Without this the next render shows the state's text instead, and they're gone.
 * `selector` must match only this box, and nothing on other pages. Runs once, when the page starts.
 */
export function useEarlyText(selector: string, initial: string, keep: (text: string) => void) {
  const value = () => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)?.value ?? null;
  // Read during the first render, before React takes the box over. Never rendered, so it can differ from the server.
  const [early] = useState(() => (typeof document === "undefined" ? null : value()));
  useEffect(() => {
    const now = value();
    if (now === null) return;
    const text = typedText(initial, early, now);
    if (text !== initial) keep(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
