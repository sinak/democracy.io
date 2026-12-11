// Sentry in the browser (docs/feedback-loop.md, "Sentry"). The SDK is a separate
// chunk loaded once the page is idle, so it never slows the first paint or
// hydration. Errors reach it through report-error.ts, which also queues the
// ones that happen before it loads. Reports go through our own /api/diag, so
// Sentry never sees a visitor's IP address, and everything is cleaned first
// (error-privacy.ts). No session replay, no tracing, no feedback widget. The
// SDK and its settings are in sentry-sdk.ts.

/** What the server puts in <meta name="dio-sentry"> (root.tsx). No meta tag: Sentry stays off. */
export interface SentryBrowserConfig {
  dsn: string;
  environment?: string;
  release?: string;
}

type SentryModule = typeof import("./sentry-sdk");

let sentry: SentryModule | null = null;
let starting = false;
const early: unknown[] = [];
const MAX_EARLY = 5;

function readConfig(): SentryBrowserConfig | null {
  try {
    const c = JSON.parse(document.querySelector<HTMLMetaElement>('meta[name="dio-sentry"]')?.content ?? "null") as SentryBrowserConfig | null;
    return c && typeof c.dsn === "string" && c.dsn ? c : null;
  } catch {
    return null;
  }
}

/** Loads and starts Sentry once, when the browser is idle. Safe to call on every render. */
export function startSentry(): void {
  if (typeof window === "undefined" || starting) return;
  const config = readConfig();
  if (!config) return;
  starting = true;
  const load = () => {
    import("./sentry-sdk")
      .then((S) => {
        S.start(config);
        sentry = S;
        for (const e of early.splice(0)) S.captureException(e);
      })
      .catch(() => {
        // Blocked or offline: our own /api/errors report still went out.
        starting = false;
        early.length = 0;
      });
  };
  if ("requestIdleCallback" in window) window.requestIdleCallback(load, { timeout: 4000 });
  else setTimeout(load, 1500);
}

/** Sends an error to Sentry, or holds it (up to 5) until Sentry has loaded. */
export function captureInSentry(error: unknown): void {
  if (sentry) sentry.captureException(error);
  else if (starting && early.length < MAX_EARLY) early.push(error);
}
