// Browser-side error reporting. Sends at most a few distinct errors per page
// load to /api/errors, which strips personal details and groups them, and the
// same errors to Sentry (diag-client.ts) with their full stack and the steps
// before them.
import { noteError } from "./feedback-context";
import { captureInSentry } from "./diag-client";
import { isClientNoise } from "./error-privacy";

let sent = 0;
const seen = new Set<string>();

/**
 * Reports an error from this page. `unhandled` marks ones nothing caught (the
 * global listeners below), so Sentry can tell them from ones an error page showed.
 */
export function reportError(error: unknown, extra?: { route?: string; unhandled?: boolean }) {
  if (typeof window === "undefined") return;
  const e = error instanceof Error ? error : new Error(typeof error === "string" ? error : "Non-Error thrown");
  // Server errors are recorded on the server; the browser only sees this placeholder.
  if (e.message === "Unexpected Server Error") return;
  const key = `${e.name}:${e.message}`;
  // Kept for the Feedback panel's technical details, even past the send limit.
  noteError(key, e.stack);
  // Extensions, ad blockers, flaky networks: not ours, and they mustn't use up the 5 reports or load Sentry.
  if (isClientNoise(e.message, e.stack)) return;
  if (seen.has(key) || sent >= 5) return;
  // The original error, not the copy: Sentry reads its cause and the frames it was thrown from.
  captureInSentry(error instanceof Error ? error : e, { unhandled: extra?.unhandled ?? false });
  seen.add(key);
  sent++;
  const body = JSON.stringify({
    name: e.name,
    message: e.message.slice(0, 1000),
    stack: (e.stack ?? "").slice(0, 4000),
    route: extra?.route ?? window.location.pathname,
  });
  try {
    if (!navigator.sendBeacon?.("/api/errors", new Blob([body], { type: "text/plain" }))) {
      void fetch("/api/errors", { method: "POST", body, keepalive: true }).catch(() => undefined);
    }
  } catch {
    /* never let reporting break the page */
  }
}

const onError = (ev: ErrorEvent) => reportError(ev.error ?? ev.message, { unhandled: true });
const onRejection = (ev: PromiseRejectionEvent) => reportError(ev.reason, { unhandled: true });
let installed = false;

/**
 * An inline script in <head> (root.tsx), so errors from before any of our modules
 * run (a script that fails while the page's code loads) are held until this
 * module takes over. Keeps at most 5.
 */
export const EARLY_ERROR_SCRIPT =
  "window.__dioEarly=[];window.__dioEarlyFn=function(e){var q=window.__dioEarly;if(q&&q.length<5)q.push('reason' in e?e.reason:(e.error||e.message))};" +
  "addEventListener('error',window.__dioEarlyFn);addEventListener('unhandledrejection',window.__dioEarlyFn);";

/**
 * Listens for uncaught errors and rejections, once. Runs as soon as this module
 * loads (below), before React hydrates, so errors during hydration (React
 * reports those as uncaught errors) and from child components' effects are
 * caught too. Takes over from EARLY_ERROR_SCRIPT and reports what it held. The
 * returned function is kept for callers; listening continues.
 */
export function installErrorReporter(): () => void {
  if (typeof window !== "undefined" && !installed) {
    installed = true;
    const w = window as unknown as { __dioEarly?: unknown[] | null; __dioEarlyFn?: EventListener };
    if (w.__dioEarlyFn) {
      window.removeEventListener("error", w.__dioEarlyFn);
      window.removeEventListener("unhandledrejection", w.__dioEarlyFn);
    }
    const held = w.__dioEarly ?? [];
    w.__dioEarly = null;
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    for (const error of held) reportError(error, { unhandled: true });
  }
  return () => undefined;
}

installErrorReporter();
