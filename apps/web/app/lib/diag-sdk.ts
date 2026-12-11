// The Sentry browser SDK, set up for errors only. Loaded lazily by
// diag-client.ts. Only the parts named here end up in the chunk: the whole
// package would also pull in session replay and the feedback widget, which we
// never turn on.
import {
  init,
  captureException,
  withScope,
  getCurrentScope,
  getIsolationScope,
  eventFiltersIntegration,
  functionToStringIntegration,
  breadcrumbsIntegration,
  linkedErrorsIntegration,
  dedupeIntegration,
  httpContextIntegration,
} from "@sentry/browser";
import { CLIENT_NOISE, SENTRY_DATA_COLLECTION, SENTRY_TUNNEL_PATH, sanitizeBreadcrumb, sanitizeEvent } from "./error-privacy";
import type { SentryBrowserConfig } from "./diag-client";

export function start(config: SentryBrowserConfig): void {
  init({
    dsn: config.dsn,
    environment: config.environment,
    release: config.release,
    tunnel: SENTRY_TUNNEL_PATH,
    dataCollection: SENTRY_DATA_COLLECTION,
    tracePropagationTargets: [],
    // Only what's needed for errors. No global handlers or timer/listener
    // wrapping (report-error.ts forwards errors, at most 5 per page, including
    // ones from before this loaded), no sessions, no tracing.
    defaultIntegrations: false,
    integrations: [
      eventFiltersIntegration(),
      functionToStringIntegration(),
      // No click or typing steps: a button's label can hold someone's text.
      breadcrumbsIntegration({ sentry: false, dom: false }),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      httpContextIntegration(),
    ],
    ignoreErrors: CLIENT_NOISE,
    // Reports of dropped events would be more requests to /api/diag, counted against the visitor's limit.
    sendClientReports: false,
    denyUrls: [/extension:\/\//i, /^(?:chrome|moz-extension|safari-(?:web-)?extension):/i],
    maxBreadcrumbs: 30,
    beforeBreadcrumb: (b) => sanitizeBreadcrumb(b),
    beforeSend: (e) => sanitizeEvent(e),
  });
}

/**
 * Reports an error, tagged with the page (as a route template) it happened on.
 * Uncaught ones are marked unhandled, as Sentry's own global handlers would.
 */
export function capture(error: unknown, page: string, unhandled = false): void {
  withScope((scope) => {
    scope.setTag("page", page);
    if (unhandled) {
      scope.addEventProcessor((event) => {
        const top = event.exception?.values?.at(-1);
        if (top) top.mechanism = { ...top.mechanism, type: "onerror", handled: false };
        return event;
      });
    }
    captureException(error);
  });
}

export function clearSteps(): void {
  getCurrentScope().clearBreadcrumbs();
  getIsolationScope().clearBreadcrumbs();
}
