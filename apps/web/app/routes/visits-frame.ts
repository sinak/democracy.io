import { env } from "~/lib/config.server";
import { makeNonce } from "~/lib/csp";
import { measurementId, visitsScript } from "~/lib/visits.server";

export function loader({ request }: { request: Request }) {
  const id = measurementId(request, env);
  if (!id) return new Response(null, { status: 404 });
  const nonce = makeNonce();
  const hosts = "https://*.google-analytics.com https://analytics.google.com https://*.analytics.google.com https://www.googletagmanager.com";
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' https://www.googletagmanager.com`,
    `connect-src ${hosts}`,
    `img-src ${hosts}`,
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return new Response(`<!doctype html><meta charset="utf-8"><body><script nonce="${nonce}">${visitsScript(id)}</script>`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
      // Keep Cloudflare from injecting a second visit counter here.
      "Cache-Control": "private, no-store, no-transform",
      "X-Robots-Tag": "noindex",
      "Referrer-Policy": "no-referrer",
    },
  });
}
