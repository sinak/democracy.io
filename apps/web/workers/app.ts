import { createRequestHandler } from "react-router";
import * as Sentry from "@sentry/cloudflare";
import { processQueuedDelivery, type QueuedDelivery } from "../app/lib/send.server";
import { relayConfig } from "../app/lib/potc.server";
import { pickTopicFromForm } from "../app/lib/deliver.server";
import { processResend, type QueuedResend } from "../app/lib/held-letters.server";
import { heldDeps } from "../app/lib/held-letters-env.server";
import { sweep } from "../app/lib/rate-limit.server";
import { runScheduledJobs } from "../app/lib/scheduled.server";
import { WEEKLY_DIGEST_CRON } from "../app/lib/cron";
import { crossSiteBlocked } from "../app/lib/cross-site.server";
import { recordError } from "../app/lib/feedback.server";
import { frameHeaders, frameable } from "../app/lib/embed";
import { legacyRedirect, legacyRedirectHeaders, staleAssetResponse } from "../app/lib/legacy-urls";
import { sentryOptions, type SentryEnv } from "../app/lib/sentry.server";

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

type WorkerEnv = Env & SentryEnv & { RELAY_URL?: string; RELAY_SECRET?: string; SENDER_URL?: string; SENDER_SECRET?: string; SESSION_SECRET?: string };

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  // Only the origin, even to ourselves: paths like /sent?r=… carry signed receipts that mustn't reach request logs.
  "Referrer-Policy": "strict-origin",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=(self)",
  // Browsers that have seen democracy.io once only ever use https. No includeSubDomains or
  // preload yet: every subdomain would have to serve https first.
  "Strict-Transport-Security": "max-age=15552000",
};

// Pages whose URLs carry signed tokens (an address, a receipt, a sign-in or confirm link), and
// their .data loader requests: never stored by browsers or shared caches, signed in or not.
const NO_STORE_PATHS = /^\/(?:write|sent|copy|sign-in|auth\/verify|confirm|welcome|account)(?:\.data|\/|$)/i;

/**
 * Sentry cron monitor for each schedule in wrangler.jsonc, with the schedule in Sentry's standard
 * crontab (weekday 1 = Monday; Cloudflare's 1 is Sunday). Any other schedule (or a manual run) checks in nowhere.
 */
const CRON_MONITORS: Record<string, { slug: string; schedule: string }> = {
  "17 * * * *": { slug: "hourly-jobs", schedule: "17 * * * *" },
  [WEEKLY_DIGEST_CRON]: { slug: "weekly-digest", schedule: "0 14 * * 1" },
};

// Trace headers a caller sends would otherwise be copied into our Sentry events.
const TRACE_HEADERS = ["sentry-trace", "baggage", "traceparent", "tracestate"];
function withoutTraceHeaders<R extends Request>(request: R): R {
  if (!TRACE_HEADERS.some((h) => request.headers.has(h))) return request;
  const headers = new Headers(request.headers);
  for (const h of TRACE_HEADERS) headers.delete(h);
  // The copy keeps the request's cf properties (country, colo) for the app.
  return new Request(request, { headers, cf: (request as { cf?: IncomingRequestCfProperties }).cf } as RequestInit) as R;
}

// withSentry reports errors from every handler below to Sentry when SENTRY_DSN is set (lib/sentry.server.ts).
const handler = Sentry.withSentry((env: WorkerEnv) => sentryOptions(env), {
  async fetch(request) {
    // Old democracy.io URLs (http, www, /privacy-policy, /%23!/…) move to where they live now.
    const moved = legacyRedirect(new URL(request.url), request.method);
    if (moved) return new Response(null, { status: 301, headers: { ...SECURITY_HEADERS, ...legacyRedirectHeaders(moved) } });
    // A script from the old site or an older deploy (cached page): refresh and reload instead of a blank page.
    const stale = staleAssetResponse(new URL(request.url), request.method);
    if (stale) return stale;
    if (crossSiteBlocked(request)) {
      return new Response("Cross-site form submissions aren't accepted.", { status: 403, headers: { "Content-Type": "text/plain" } });
    }
    const res = await requestHandler(request);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
    const url = new URL(request.url);
    // HTML pages get their full CSP (with a nonce) from entry.server.tsx; keep it.
    for (const [k, v] of Object.entries(frameHeaders(url))) if (k !== "Content-Security-Policy" || !out.headers.has(k)) out.headers.set(k, v);
    // Keeps other sites' windows from holding a handle on ours. Embeds are framed, not opened, so they skip it.
    if (!frameable(url)) out.headers.set("Cross-Origin-Opener-Policy", "same-origin");
    if (NO_STORE_PATHS.test(url.pathname)) out.headers.set("Cache-Control", "private, no-store");
    // The header shows whether you're signed in, so pages rendered for a
    // signed-in visitor must never be stored by a shared cache.
    // Share images (/og/*) are the same for everyone, so they skip both.
    if (!new URL(request.url).pathname.startsWith("/og/")) {
      if (/(?:^|;\s*)dio_session=/.test(request.headers.get("Cookie") ?? "")) {
        out.headers.set("Cache-Control", "private, no-store");
      }
      out.headers.append("Vary", "Cookie");
    }
    return out;
  },

  // Background deliveries when the relay or Phantom was briefly down, and resends of
  // letters an office's broken form rejected (lib/held-letters.server.ts).
  async queue(batch, env: WorkerEnv) {
    for (const msg of batch.messages) {
      const job = msg.body as QueuedDelivery | QueuedResend;
      try {
        if (job.kind === "resend") {
          const deps = heldDeps();
          if (deps) await processResend(deps, job);
          msg.ack();
          continue;
        }
        const r = await processQueuedDelivery(
          {
            db: env.DB,
            relay: relayConfig(env),
            topicFor: pickTopicFromForm,
            hold: env.SESSION_SECRET ? { secret: env.SESSION_SECRET } : undefined,
          },
          job,
          msg.attempts,
        );
        if (r === "retry") msg.retry({ delaySeconds: Math.min(60 * 2 ** msg.attempts, 3600) });
        else msg.ack();
      } catch (err) {
        Sentry.captureException(err, { tags: { source: "queue" } });
        await recordError(env.DB, { source: "queue", name: (err as Error).name, message: (err as Error).message ?? String(err), stack: (err as Error).stack });
        msg.retry({ delaySeconds: 300 });
      }
    }
  },

  async scheduled(controller, env: WorkerEnv) {
    const run = async () => {
      // allSettled: one failing job mustn't end the handler while the other is still running.
      const results = await Promise.allSettled([sweep(env.DB), runScheduledJobs(env as never, controller.cron)]);
      const failures = results.flatMap((r) => (r.status === "rejected" ? [r.reason instanceof Error ? r.reason : new Error(String(r.reason))] : []));
      for (const err of failures) {
        Sentry.captureException(err, { tags: { source: "cron", cron: controller.cron } });
        await recordError(env.DB, { source: "cron", name: err.name, message: err.message, stack: err.stack }).catch(() => undefined);
      }
      // Thrown after both jobs are done, so the cron monitor records this run as failed.
      if (failures.length) throw new Error(`${failures.length} scheduled job(s) failed`);
    };
    // In production, each run checks in with a Sentry cron monitor, so a run that never happens,
    // hangs or fails raises an alert. Awaited, not handed to waitUntil: withSentry sends its events when this returns.
    const monitor = env.SENTRY_ENVIRONMENT === "production" ? CRON_MONITORS[controller.cron] : undefined;
    try {
      if (monitor) {
        await Sentry.withMonitor(monitor.slug, run, {
          schedule: { type: "crontab", value: monitor.schedule },
          timezone: "Etc/UTC",
          checkinMargin: 10,
          maxRuntime: 15,
        });
      } else {
        await run();
      }
    } catch {
      // Already reported above, job by job.
    }
  },
} satisfies ExportedHandler<WorkerEnv, QueuedDelivery | QueuedResend>);

export default {
  ...handler,
  fetch: (request, env, ctx) => (handler.fetch as ExportedHandlerFetchHandler<WorkerEnv>)(withoutTraceHeaders(request), env, ctx),
} satisfies ExportedHandler<WorkerEnv, QueuedDelivery | QueuedResend>;
