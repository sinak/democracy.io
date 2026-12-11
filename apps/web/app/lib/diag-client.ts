// Sentry in the browser (docs/feedback-loop.md, "Sentry"). Named "diag" so
// content blockers that match "sentry" can't block this file, which the main
// bundle imports. The SDK itself (diag-sdk.ts) is a separate chunk, loaded when
// the browser is idle after the page has hydrated (startSentry, called from
// root.tsx), or at once when an error happens first, so it never slows the
// first paint or hydration; if a blocker stops it, nothing else breaks.
// Errors reach it through report-error.ts, which starts listening as soon as
// this code loads; ones from before the SDK arrives are held (up to 5) with the
// page they happened on. Reports go through our own /api/diag, so Sentry never
// sees a visitor's IP address, and are cleaned in the browser and again there
// (error-privacy.ts). No session replay, no tracing, no feedback widget.
import { routeTemplate } from "./route-template";

/** What the server puts in <meta name="dio-sentry"> (root.tsx). No meta tag: Sentry stays off. */
export interface SentryBrowserConfig {
  dsn: string;
  environment?: string;
  release?: string;
}

type DiagSdk = typeof import("./diag-sdk");

let sdk: DiagSdk | null = null;
let state: "idle" | "waiting" | "loading" | "failed" = "idle";
let cancelIdle: (() => void) | null = null;
const early: Array<{ error: unknown; page: string; unhandled: boolean }> = [];
const MAX_EARLY = 5;

function readConfig(): SentryBrowserConfig | null {
  try {
    const c = JSON.parse(document.querySelector<HTMLMetaElement>('meta[name="dio-sentry"]')?.content ?? "null") as SentryBrowserConfig | null;
    return c && typeof c.dsn === "string" && c.dsn ? c : null;
  } catch {
    return null;
  }
}

function load() {
  if (state === "loading" || state === "failed" || sdk) return;
  const config = readConfig();
  if (!config) {
    state = "failed";
    early.length = 0;
    return;
  }
  cancelIdle?.();
  state = "loading";
  import("./diag-sdk")
    .then((S) => {
      S.start(config);
      sdk = S;
      for (const { error, page, unhandled } of early.splice(0)) S.capture(error, page, unhandled);
    })
    .catch(() => {
      // Blocked or offline: our own /api/errors report still went out.
      state = "failed";
      early.length = 0;
    });
}

/** Loads Sentry once the browser is idle. Safe to call more than once. */
export function startSentry(): void {
  if (typeof window === "undefined" || state !== "idle") return;
  if (!readConfig()) {
    state = "failed";
    return;
  }
  state = "waiting";
  if ("requestIdleCallback" in window) {
    const id = window.requestIdleCallback(load, { timeout: 4000 });
    cancelIdle = () => window.cancelIdleCallback(id);
  } else {
    const id = setTimeout(load, 1500);
    cancelIdle = () => clearTimeout(id);
  }
}

/** Sends an error to Sentry, or holds it (up to 5) and loads Sentry now. */
export function captureInSentry(error: unknown, { unhandled = false }: { unhandled?: boolean } = {}): void {
  if (typeof window === "undefined" || state === "failed") return;
  const page = routeTemplate(window.location.pathname);
  if (sdk) return sdk.capture(error, page, unhandled);
  if (early.length < MAX_EARLY) early.push({ error, page, unhandled });
  load();
}

/** Forgets the steps Sentry recorded (signing out, deleting the account). */
export function clearDiagSteps(): void {
  sdk?.clearSteps();
}
