import { createRequestHandler } from "react-router";
import { processQueuedDelivery, type QueuedDelivery } from "../app/lib/send.server";
import { sweep } from "../app/lib/rate-limit.server";
import { runScheduledJobs } from "../app/lib/scheduled.server";

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

type WorkerEnv = Env & { RELAY_URL?: string; RELAY_SECRET?: string };

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=(self)",
};

export default {
  async fetch(request) {
    const res = await requestHandler(request);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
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
      } catch {
        msg.retry({ delaySeconds: 300 });
      }
    }
  },

  async scheduled(controller, env: WorkerEnv, ctx) {
    ctx.waitUntil(Promise.all([sweep(env.DB), runScheduledJobs(env as never, controller.cron)]));
  },
} satisfies ExportedHandler<WorkerEnv, QueuedDelivery>;
