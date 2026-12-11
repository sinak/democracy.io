// The Sentry browser SDK, set up for errors only. Loaded lazily by
// sentry-browser.ts. Only the parts named here end up in the chunk: the whole
// package would also pull in session replay and the feedback widget, which we
// never turn on.
import {
  init,
  captureException,
  eventFiltersIntegration,
  functionToStringIntegration,
  browserApiErrorsIntegration,
  breadcrumbsIntegration,
  linkedErrorsIntegration,
  dedupeIntegration,
  httpContextIntegration,
} from "@sentry/browser";
import { CLIENT_NOISE, SENTRY_DATA_COLLECTION, SENTRY_TUNNEL_PATH, sanitizeBreadcrumb, sanitizeEvent } from "./error-privacy";
import type { SentryBrowserConfig } from "./sentry-browser";

export { captureException };

export function start(config: SentryBrowserConfig): void {
  init({
    dsn: config.dsn,
    environment: config.environment,
    release: config.release,
    tunnel: SENTRY_TUNNEL_PATH,
    dataCollection: SENTRY_DATA_COLLECTION,
    // Only what's needed for errors: no global handlers (report-error.ts forwards
    // errors, including ones from before this loaded), no sessions, no tracing.
    defaultIntegrations: false,
    integrations: [
      eventFiltersIntegration(),
      functionToStringIntegration(),
      browserApiErrorsIntegration(),
      breadcrumbsIntegration({ sentry: false }),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      httpContextIntegration(),
    ],
    ignoreErrors: CLIENT_NOISE,
    denyUrls: [/extension:\/\//i, /^(?:chrome|moz-extension|safari-(?:web-)?extension):/i],
    maxBreadcrumbs: 30,
    beforeBreadcrumb: (b) => sanitizeBreadcrumb(b),
    beforeSend: (e) => sanitizeEvent(e),
  });
}
