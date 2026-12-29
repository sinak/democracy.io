import { frameHeaders, frameable } from "../app/lib/embed";

export const SECURITY_HEADERS: Record<string, string> = {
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

export function withResponseHeaders(request: Request, res: Response) {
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
  if (!url.pathname.startsWith("/og/")) {
    if (url.pathname !== "/visits-frame" && /(?:^|;\s*)dio_session=/.test(request.headers.get("Cookie") ?? "")) {
      out.headers.set("Cache-Control", "private, no-store");
    }
    out.headers.append("Vary", "Cookie");
  }
  if (/^\/resend(?:\.data|\/|$)/i.test(url.pathname)) {
    out.headers.set("Cache-Control", "private, no-store, no-transform");
    out.headers.set("Referrer-Policy", "same-origin");
    out.headers.set("X-Robots-Tag", "noindex");
  }
  return out;
}
