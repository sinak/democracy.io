// Content-Security-Policy for HTML pages (set in entry.server.tsx).
// Scripts must come from this site or carry the per-response nonce, so an injected
// <script> can't run. Cloudflare Web Analytics (added to pages at the edge) is the
// one outside script. Images may come from anywhere: office CAPTCHAs come from each
// office's form or the delivery service, and we don't control those hosts or schemes. Violations are reported to /api/csp-report.

import { routeTemplate } from "./route-template";

export function makeNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function contentSecurityPolicy({ nonce, frameable }: { nonce: string; frameable: boolean }): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' https://static.cloudflareinsights.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src * data: blob:",
    "font-src 'self'",
    "connect-src 'self' https://cloudflareinsights.com",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Only the embeddable send flow may sit in another site's frame (lib/embed.ts).
    frameable ? "frame-ancestors *" : "frame-ancestors 'none'",
    "report-uri /api/csp-report",
  ].join("; ");
}

const DIRECTIVE = /^(?:default|script|style|img|font|connect|media|worker|frame|child|object|base|form|manifest)(?:-[a-z]+)*$/;
const EXTENSION = /^(?:(?:chrome|moz|safari|safari-web|ms-browser)-extension|webkit-masked-url):/;

/**
 * "CSP blocked script-src-elem from evil.example.com" and the page as a route template, or null
 * for a report that isn't ours to fix (extensions, another site's page, junk). Never keeps a
 * full URL, a query string, a handle or a draft's slug.
 */
export function describeViolation(report: unknown, siteOrigin: string): { message: string; page: string } | null {
  if (!report || typeof report !== "object") return null;
  const r = report as Record<string, unknown>;
  const directive = String(r["effective-directive"] ?? r["violated-directive"] ?? "").split(" ")[0];
  if (!DIRECTIVE.test(directive)) return null;
  const blocked = String(r["blocked-uri"] ?? "");
  const source = String(r["source-file"] ?? "");
  if (EXTENSION.test(blocked) || EXTENSION.test(source)) return null;
  let doc: URL;
  try {
    doc = new URL(String(r["document-uri"] ?? ""));
  } catch {
    return null;
  }
  if (doc.origin !== siteOrigin) return null;
  let what = blocked;
  try {
    if (/^https?:/.test(blocked)) what = new URL(blocked).host;
  } catch {
    what = "an address";
  }
  if (!/^[\w.:-]{1,100}$/.test(what)) what = "something else";
  return { message: `CSP blocked ${directive} from ${what}`, page: routeTemplate(doc.pathname) };
}

/** "public, max-age=300, s-maxage=86400" → "private, max-age=300": browsers may keep a page, shared caches may not. */
export function privateCacheControl(value: string): string {
  const parts = value
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p && !/^(?:public|private|s-maxage=\d+|stale-while-revalidate=\d+|stale-if-error=\d+)$/i.test(p));
  return ["private", ...parts].join(", ");
}
