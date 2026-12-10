import { createRequestHandler } from "react-router";
import { processQueuedDelivery, type QueuedDelivery } from "../app/lib/send.server";
import { sweep } from "../app/lib/rate-limit.server";
import { runScheduledJobs } from "../app/lib/scheduled.server";
import { crossSiteBlocked } from "../app/lib/cross-site.server";
import { recordError } from "../app/lib/feedback.server";
import { frameHeaders } from "../app/lib/embed";
import { legacyRedirect, legacyRedirectHeaders } from "../app/lib/legacy-urls";

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

type WorkerEnv = Env & { RELAY_URL?: string; RELAY_SECRET?: string };

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  // Only the origin, even to ourselves: paths like /sent?r=… carry signed receipts that mustn't reach request logs.
  "Referrer-Policy": "strict-origin",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=(self)",
};

export default {
  async fetch(request) {
    // Old democracy.io URLs (http, www, /privacy-policy, /%23!/…) move to where they live now.
    const moved = legacyRedirect(new URL(request.url), request.method);
    if (moved) return new Response(null, { status: 301, headers: { ...SECURITY_HEADERS, ...legacyRedirectHeaders(moved) } });
    if (crossSiteBlocked(request)) {
      return new Response("Cross-site form submissions aren't accepted.", { status: 403, headers: { "Content-Type": "text/plain" } });
    }
    const res = await requestHandler(request);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
    for (const [k, v] of Object.entries(frameHeaders(new URL(request.url)))) out.headers.set(k, v);
    // The header shows whether you're signed in, so pages rendered for a
    // signed-in visitor must never be stored by a shared cache.
    if (/(?:^|;\s*)dio_session=/.test(request.headers.get("Cookie") ?? "")) {
      out.headers.set("Cache-Control", "private, no-store");
    }
    out.headers.append("Vary", "Cookie");
    return out;
  },

  // Background deliveries when the relay or Phantom was briefly down.
  async queue(batch, env: WorkerEnv) {
    for (const msg of batch.messages) {
      const job = msg.body as QueuedDelivery;
      try {
        const r = await processQueuedDelivery({ db: env.DB, relay: { url: env.RELAY_URL, secret: env.RELAY_SECRET } }, job, msg.attempts);
        if (r === "retry") msg.retry({ delaySeconds: Math.min(60 * 2 ** msg.attempts, 3600) });
        else msg.ack();
      } catch (err) {
        await recordError(env.DB, { source: "queue", name: (err as Error).name, message: (err as Error).message ?? String(err), stack: (err as Error).stack });
        msg.retry({ delaySeconds: 300 });
      }
    }
  },

  async scheduled(controller, env: WorkerEnv, ctx) {
    ctx.waitUntil(
      Promise.all([sweep(env.DB), runScheduledJobs(env as never, controller.cron)]).catch((err: Error) =>
        recordError(env.DB, { source: "cron", name: err.name, message: err.message, stack: err.stack }),
      ),
    );
  },
} satisfies ExportedHandler<WorkerEnv, QueuedDelivery>;
