// Browser-side error reporting. Sends at most a few distinct errors per page
// load to /api/errors, which strips personal details and groups them, and the
// same errors to Sentry (diag-client.ts) with their full stack and the steps
// before them.
import { noteError } from "./feedback-context";
import { captureInSentry } from "./diag-client";

let sent = 0;
const seen = new Set<string>();

export function reportError(error: unknown, extra?: { route?: string }) {
  if (typeof window === "undefined") return;
  const e = error instanceof Error ? error : new Error(typeof error === "string" ? error : "Non-Error thrown");
  // Server errors are recorded on the server; the browser only sees this placeholder.
  if (e.message === "Unexpected Server Error") return;
  const key = `${e.name}:${e.message}`;
  // Kept for the Feedback panel's technical details, even past the send limit.
  noteError(key, e.stack);
  if (seen.has(key) || sent >= 5) return;
  // The original error, not the copy: Sentry reads its cause and the frames it was thrown from.
  captureInSentry(error instanceof Error ? error : e);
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

const onError = (ev: ErrorEvent) => reportError(ev.error ?? ev.message);
const onRejection = (ev: PromiseRejectionEvent) => reportError(ev.reason);
let installed = false;

/**
 * Listens for uncaught errors and rejections, once. Runs as soon as this module
 * loads (below), before React hydrates, so errors during hydration (React
 * reports those as uncaught errors) and from child components' effects are
 * caught too. The returned function is kept for callers; listening continues.
 */
export function installErrorReporter(): () => void {
  if (typeof window !== "undefined" && !installed) {
    installed = true;
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
  }
  return () => undefined;
}

installErrorReporter();
