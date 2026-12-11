// React Router's default Workers entry, plus handleError so loader, action and
// render errors are recorded (personal details stripped) for triage, and sent
// to Sentry (cleaned by lib/error-privacy.ts) when it's on.
import type { EntryContext, HandleErrorFunction, RouterContextProvider } from "react-router";
import { ServerRouter } from "react-router";
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";
import { waitUntil } from "cloudflare:workers";
import { captureException } from "@sentry/cloudflare";
import { env } from "~/lib/config.server";
import { isNoise, recordError, scrub } from "~/lib/feedback.server";
import { routeTemplate } from "~/lib/route-template";
import { contentSecurityPolicy, makeNonce, privateCacheControl } from "~/lib/csp";
import { frameable } from "~/lib/embed";
import { NonceContext } from "~/components/nonce";

export const streamTimeout = 5_000;

export const handleError: HandleErrorFunction = (error, { request }) => {
  if (request.signal.aborted || isNoise(error)) return;
  const e = error instanceof Error ? error : new Error(String(error));
  // Logs never get the raw error: it can quote what someone typed.
  console.error(scrub(`${e.name}: ${e.message}`).slice(0, 500));
  // The original error: Sentry reads its stack and cause. No-op when Sentry is off.
  captureException(error, { tags: { source: "server", route: routeTemplate(new URL(request.url).pathname) } });
  waitUntil(
    recordError(env.DB, {
      source: "server",
      name: e.name,
      message: e.message,
      stack: e.stack,
      route: new URL(request.url).pathname,
      userAgent: request.headers.get("User-Agent"),
    }),
  );
};

export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  _loadContext: RouterContextProvider,
) {
  // A fresh nonce per response lets our own inline scripts run under the CSP (lib/csp.ts).
  const nonce = makeNonce();
  responseHeaders.set("Content-Security-Policy", contentSecurityPolicy({ nonce, frameable: frameable(new URL(request.url)) }));
  // A page and its nonce must never be handed to someone else by a shared cache. Routes' public
  // caching still applies to their .data responses, which hold no nonce.
  const cacheControl = responseHeaders.get("Cache-Control");
  if (cacheControl) responseHeaders.set("Cache-Control", privateCacheControl(cacheControl));

  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, { status: responseStatusCode, headers: responseHeaders });
  }

  let shellRendered = false;
  const userAgent = request.headers.get("user-agent");

  const app = (
    <NonceContext.Provider value={nonce}>
      <ServerRouter context={routerContext} url={request.url} nonce={nonce} />
    </NonceContext.Provider>
  );
  const body = await renderToReadableStream(app, {
    nonce,
    signal: AbortSignal.timeout(streamTimeout + 1000),
    onError(error: unknown) {
      responseStatusCode = 500;
      if (shellRendered) {
        console.error(scrub(String((error as Error)?.message ?? error)).slice(0, 500));
        // Errors while streaming after the shell never reach handleError.
        if (!request.signal.aborted && !isNoise(error)) captureException(error, { tags: { source: "server-stream", route: routeTemplate(new URL(request.url).pathname) } });
      }
    },
  });
  shellRendered = true;

  if ((userAgent && isbot(userAgent)) || routerContext.isSpaMode) {
    await body.allReady;
  }

  responseHeaders.set("Content-Type", "text/html");
  return new Response(body, { headers: responseHeaders, status: responseStatusCode });
}
