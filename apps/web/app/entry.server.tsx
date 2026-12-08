// React Router's default Workers entry, plus handleError so loader, action and
// render errors are recorded (personal details stripped) for triage.
import type { EntryContext, HandleErrorFunction, RouterContextProvider } from "react-router";
import { ServerRouter } from "react-router";
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";
import { waitUntil } from "cloudflare:workers";
import { env } from "~/lib/config.server";
import { isNoise, recordError, scrub } from "~/lib/feedback.server";

export const streamTimeout = 5_000;

export const handleError: HandleErrorFunction = (error, { request }) => {
  if (request.signal.aborted || isNoise(error)) return;
  const e = error instanceof Error ? error : new Error(String(error));
  // Logs never get the raw error: it can quote what someone typed.
  console.error(scrub(`${e.name}: ${e.message}`).slice(0, 500));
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
  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, { status: responseStatusCode, headers: responseHeaders });
  }

  let shellRendered = false;
  const userAgent = request.headers.get("user-agent");

  const body = await renderToReadableStream(<ServerRouter context={routerContext} url={request.url} />, {
    signal: AbortSignal.timeout(streamTimeout + 1000),
    onError(error: unknown) {
      responseStatusCode = 500;
      if (shellRendered) console.error(scrub(String((error as Error)?.message ?? error)).slice(0, 500));
    },
  });
  shellRendered = true;

  if ((userAgent && isbot(userAgent)) || routerContext.isSpaMode) {
    await body.allReady;
  }

  responseHeaders.set("Content-Type", "text/html");
  return new Response(body, { headers: responseHeaders, status: responseStatusCode });
}
