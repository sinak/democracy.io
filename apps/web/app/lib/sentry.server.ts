// Sentry in the Worker (docs/feedback-loop.md, "Sentry"). workers/app.ts wraps
// the Worker with withSentry(sentryOptions, …), which reports errors from
// requests, the queue and the crons; entry.server.tsx reports loader, action
// and render errors. Errors only: no tracing (request spans would carry
// addresses in third-party URLs), no console breadcrumbs, and every event is
// cleaned by sanitizeEvent before it leaves. SENTRY_DSN unset: Sentry is off.
import type { CloudflareOptions } from "@sentry/cloudflare";
import { env } from "./config.server";
import { SENTRY_DATA_COLLECTION, sanitizeBreadcrumb, sanitizeEvent } from "./error-privacy";
import type { SentryBrowserConfig } from "./sentry-browser";

export interface SentryEnv {
  /** The project's DSN (public; it's in every page). Unset: Sentry is off. */
  SENTRY_DSN?: string;
  /** "production" or "staging". */
  SENTRY_ENVIRONMENT?: string;
  /** "1" to report from `npm run dev` too (as "development"). */
  SENTRY_DEV?: string;
}

/** The project's issues in Sentry (org taskforceis, project democracy-io). */
export const SENTRY_ISSUES_URL = "https://taskforceis.sentry.io/issues/?project=4512581983207424";

/** `npm run dev` never reports to Sentry, unless SENTRY_DEV=1 is in .dev.vars. */
function off(e: SentryEnv): boolean {
  return !e.SENTRY_DSN || (import.meta.env.DEV && e.SENTRY_DEV !== "1");
}

/** The commit this Worker was built from (vite.config.ts), as the Sentry release. */
export function buildRelease(): string | undefined {
  return typeof __BUILD_SHA__ === "string" && __BUILD_SHA__ ? __BUILD_SHA__ : undefined;
}

export function sentryOptions(e: SentryEnv): CloudflareOptions | undefined {
  if (off(e)) return undefined;
  return {
    dsn: e.SENTRY_DSN,
    environment: import.meta.env.DEV ? "development" : e.SENTRY_ENVIRONMENT || "production",
    release: buildRelease(),
    dataCollection: SENTRY_DATA_COLLECTION,
    maxBreadcrumbs: 30,
    // Console output can print anything; sanitizeBreadcrumb drops it too.
    integrations: (defaults) => defaults.filter((i) => i.name !== "Console"),
    beforeBreadcrumb: (b) => sanitizeBreadcrumb(b),
    beforeSend: (event) => sanitizeEvent(event),
  };
}

/** What the browser needs to report to Sentry, put in the page by root.tsx. Null when Sentry is off. */
export function sentryBrowserConfig(): SentryBrowserConfig | null {
  if (off(env) || !env.SENTRY_DSN) return null;
  return { dsn: env.SENTRY_DSN, environment: import.meta.env.DEV ? "development" : env.SENTRY_ENVIRONMENT || "production", release: buildRelease() };
}
